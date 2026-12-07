import { pipeline, type Writable } from "node:stream"
import { finished } from "node:stream/promises"
import { createCompressor, selectEncoding } from "./stream-compression"

// OpenNext 내장 aws-lambda-streaming 은 brotli 품질을 안 정해 기본값 11 로 돈다. 홈 HTML(2.6MB) 하나에
// CPU 1.5초가 들어 스트리밍이 오히려 느려진다. 그래서 압축만 바꾼 래퍼를 쓴다(품질 5, 15ms).
// 내장 래퍼의 edge 라우트 처리는 이 앱에 edge 라우트가 없어 뺐다. OpenNext 를 올리면 dist/overrides/wrappers/aws-lambda-streaming.js 와 다시 비교할 것.

type ResponsePrelude = {
  statusCode: number
  cookies: string[]
  headers: Record<string, string>
}

type InternalEvent = {
  method: string
  headers: Record<string, string | undefined>
}

type StreamCreator = {
  writeHeaders: (prelude: ResponsePrelude) => Writable
  /** abort 되면 OpenNext 가 렌더를 멈춘다 */
  abortSignal: AbortSignal
}

type OpenNextHandler = (
  event: InternalEvent,
  options: { streamCreator: StreamCreator }
) => Promise<unknown>

type Converter = { convertFrom: (event: unknown) => Promise<InternalEvent> }

type LambdaResponseStream = Writable & {
  setContentType: (contentType: string) => void
}

type LambdaContext = { callbackWaitsForEmptyEventLoop: boolean }

type StreamingHandler = (
  event: object,
  responseStream: LambdaResponseStream,
  context: LambdaContext
) => Promise<void>

// Lambda Node 런타임이 주는 전역
declare const awslambda: {
  streamifyResponse: (handler: StreamingHandler) => StreamingHandler
}

const wrapper = async (handler: OpenNextHandler, converter: Converter) =>
  awslambda.streamifyResponse(async (event, responseStream, context) => {
    context.callbackWaitsForEmptyEventLoop = false

    if ("type" in event) {
      responseStream.end(JSON.stringify({ type: "warmer" }))
      return
    }

    const abort = new AbortController()
    let headersWritten = false

    responseStream.on("error", (error) => {
      console.error("[streaming-wrapper] response stream error:", error)
      abort.abort()
    })

    // 다 보내기 전에 끊기면 읽는 쪽이 없는 채로 렌더가 남는다
    responseStream.on("close", () => {
      if (!responseStream.writableFinished) abort.abort()
    })

    const internalEvent = await converter.convertFrom(event)
    // Next 는 미들웨어·headers() 에서 rsc 헤더를 지운다. 상품 generateMetadata 가 사이트 안 요청인지 알 수 있게 여기서 옮겨 싣는다
    internalEvent.headers["x-rsc-request"] =
      internalEvent.headers.rsc === "1" ? "1" : "0"

    const streamCreator: StreamCreator = {
      abortSignal: abort.signal,
      writeHeaders: (prelude) => {
        headersWritten = true
        const headers = { ...prelude.headers }
        const encoding = selectEncoding({
          method: internalEvent.method,
          statusCode: prelude.statusCode,
          headers,
          acceptEncoding: internalEvent.headers["accept-encoding"],
        })

        if (encoding) {
          headers["content-encoding"] = encoding
          // 압축하면 원래 길이가 아니다
          delete headers["content-length"]
        }

        responseStream.setContentType(
          "application/vnd.awslambda.http-integration-response"
        )
        responseStream.write(JSON.stringify({ ...prelude, headers }))
        responseStream.write(new Uint8Array(8))

        if (!encoding) return responseStream

        const compressor = createCompressor(encoding)
        // 실패는 위 error 핸들러가 남긴다. pipeline 은 한쪽이 끊기면 다른 쪽도 정리한다
        pipeline(compressor, responseStream, () => {})

        return compressor
      },
    }

    const sent = finished(responseStream, { readable: false }).catch(() => {})

    try {
      await handler(internalEvent, { streamCreator })
    } catch (error) {
      if (headersWritten) throw error

      // 그냥 던지면 Lambda 가 빈 200 을 내보낸다
      console.error("[streaming-wrapper] failed before headers:", error)
      streamCreator
        .writeHeaders({
          statusCode: 500,
          cookies: [],
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
          },
        })
        .end("Internal Server Error")
    }

    // 압축기에 남은 끝부분까지 나간 뒤에 호출을 끝낸다
    if (headersWritten) await sent
  })

const streamingWrapper = {
  wrapper,
  name: "almondyoung-lambda-streaming",
  supportStreaming: true,
}

export default streamingWrapper
