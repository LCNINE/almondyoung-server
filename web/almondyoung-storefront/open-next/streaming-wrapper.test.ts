import { PassThrough, Transform, type Writable } from "node:stream"
import zlib from "node:zlib"
import { beforeAll, describe, expect, it, vi } from "vitest"
import type wrapperModule from "./streaming-wrapper"

type Wrapper = (typeof wrapperModule)["wrapper"]
type Handler = Parameters<Wrapper>[0]

let wrapper: Wrapper

beforeAll(async () => {
  vi.stubGlobal("awslambda", {
    streamifyResponse: (handler: unknown) => handler,
  })
  wrapper = (await import("./streaming-wrapper")).default.wrapper
})

async function invoke(
  handler: Handler,
  acceptEncoding = "br",
  responseStream = new PassThrough({ highWaterMark: 1 << 20 }),
  requestHeaders: Record<string, string> = {}
) {
  const lambda = await wrapper(handler, {
    convertFrom: async () => ({
      method: "GET",
      headers: { "accept-encoding": acceptEncoding, ...requestHeaders },
    }),
  })
  const stream = Object.assign(responseStream, { setContentType: vi.fn() })
  const chunks: Uint8Array[] = []

  stream.on("data", (chunk: Buffer) => chunks.push(new Uint8Array(chunk)))
  await lambda({}, stream, { callbackWaitsForEmptyEventLoop: true })

  const raw = Buffer.concat(chunks)
  const end = raw.indexOf("\0".repeat(8))

  return {
    finished: stream.writableFinished,
    prelude: JSON.parse(raw.subarray(0, end).toString()),
    body: raw.subarray(end + 8),
  }
}

const respond =
  (body: string, over: { statusCode?: number; type?: string } = {}): Handler =>
  async (_event, { streamCreator }) => {
    // OpenNext 처럼 응답을 흘려 넣고 끝나기를 기다리지 않는다
    const out: Writable = streamCreator.writeHeaders({
      statusCode: over.statusCode ?? 200,
      cookies: ["a=1", "b=2"],
      headers: {
        ...(over.type === undefined ? {} : { "content-type": over.type }),
        "content-length": String(Buffer.byteLength(body)),
      },
    })
    const source = new Transform({
      transform: (chunk, _encoding, callback) => callback(null, chunk),
    })
    source.pipe(out)
    if (body) source.write(body)
    source.end()
  }

describe("streaming wrapper", () => {
  it("압축한 본문을 끝까지 보낸 뒤에 호출을 끝낸다", async () => {
    const html = "<p>아몬드영</p>".repeat(20_000)
    const { finished, prelude, body } = await invoke(
      respond(html, { type: "text/html" })
    )

    expect(finished).toBe(true)
    expect(zlib.brotliDecompressSync(new Uint8Array(body)).toString()).toBe(
      html
    )
    expect(prelude).toEqual({
      statusCode: 200,
      cookies: ["a=1", "b=2"],
      headers: { "content-type": "text/html", "content-encoding": "br" },
    })
  })

  it("본문 없는 리다이렉트는 압축하지 않고 그대로 끝낸다", async () => {
    const { finished, prelude, body } = await invoke(
      respond("", { statusCode: 308 })
    )

    expect(finished).toBe(true)
    expect(prelude.statusCode).toBe(308)
    expect(prelude.headers["content-encoding"]).toBeUndefined()
    expect(body).toHaveLength(0)
  })

  it("헤더를 보내기 전에 실패하면 빈 200 이 아니라 500 으로 답한다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})

    const { finished, prelude, body } = await invoke(async () => {
      throw new Error("boom")
    }, "identity")

    expect(finished).toBe(true)
    expect(prelude.statusCode).toBe(500)
    expect(body.toString()).toBe("Internal Server Error")
  })

  it("보내는 도중 끊기면 렌더를 멈추라고 알리고 호출도 끝난다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const stream = new PassThrough()
    let aborted = false

    await invoke(
      async (_event, { streamCreator }) => {
        const out = streamCreator.writeHeaders({
          statusCode: 200,
          cookies: [],
          headers: { "content-type": "text/html" },
        })
        out.on("error", () => {})
        streamCreator.abortSignal.addEventListener("abort", () => {
          aborted = true
        })
        out.write("<p>앞부분</p>")
        await new Promise((resolve) => setTimeout(resolve, 20))
        stream.destroy(new Error("client gone"))
      },
      "br",
      stream
    )

    expect(aborted).toBe(true)
  })

  it.each([
    [{ rsc: "1" }, "1"],
    [{}, "0"],
    [{ "x-rsc-request": "1" }, "0"],
  ])(
    "사이트 안 요청 여부를 rsc 헤더에서 옮겨 싣는다 %o",
    async (requestHeaders, expected) => {
      let seen: string | undefined

      await invoke(
        async (event, options) => {
          seen = event.headers["x-rsc-request"]
          await respond("ok")(event, options)
        },
        "identity",
        undefined,
        requestHeaders
      )

      expect(seen).toBe(expected)
    }
  )
})
