// 막는 항목은 고쳐야 넘어가고, 해상도·흰 띠 경고만 남았으면 고객이 그대로 진행을 고를 수 있다
export function issuesDecision(
  issues: string[],
  warnings: string[],
  edgeWarnings: string[],
  fontWarning = false
) {
  const blocking = issues.filter((issue) => !warnings.includes(issue))
  const hasWarning =
    warnings.length > 0 || edgeWarnings.length > 0 || fontWarning

  return { blocking, canProceed: blocking.length === 0 && hasWarning }
}
