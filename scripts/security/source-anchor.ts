import * as ts from 'typescript';

/**
 * 소스 한 곳을 `클래스`·`클래스.메서드`·`함수` 이름으로 가리켜 그 원문을 돌려준다. 없으면 null.
 *
 * 줄 번호로 가리키면 위쪽에 무관한 코드가 들어오기만 해도 어긋난다. 이름은 그 코드 자체가 바뀔 때만 어긋난다.
 *
 * `클래스` 만 적으면 메서드를 뺀 나머지(클래스 데코레이터·필드·생성자)다. 메서드까지 넣으면 클래스 가드가
 * 사라져도 어느 메서드에 남은 같은 데코레이터가 대신 걸려 통과한다.
 */
export function anchoredSource(source: string, anchor: string): string | null {
  const file = ts.createSourceFile('anchor.ts', source, ts.ScriptTarget.Latest, true);
  const [owner, member] = anchor.split('.');

  for (const node of file.statements) {
    if (ts.isFunctionDeclaration(node) && !member && node.name?.text === owner) return node.getText(file);
    if (!ts.isClassDeclaration(node) || node.name?.text !== owner) continue;

    const methods = node.members.filter(ts.isMethodDeclaration);
    if (member) {
      const found = methods.filter((m) => m.name.getText(file) === member);
      return found.length > 0 ? found.map((m) => m.getText(file)).join('\n') : null;
    }

    let text = '';
    let from = node.getStart(file);
    for (const method of methods) {
      text += source.slice(from, method.getStart(file));
      from = method.end;
    }
    return text + source.slice(from, node.end);
  }
  return null;
}
