const ENTRANCE_WORD = /공동현관|현관|비밀번호|비번|출입|유리문/;
const CODE_SIGN = /[#*][\s-]*\d|\d[\s-]*[#*]/;
const RUN = /[0-9#*](?:[\s-]*[0-9#*])*/g;
const PHONE = /^(?:01[016789]\d{7,8}|02\d{7,8}|0[3-6]\d{8,9}|0[78]0\d{7,8})$/;
const UNIT = /^(?:호(?!출)|동|층|번지|년|원|개)/;

function isCode(run: string, minLength: number): boolean {
  const code = run.replace(/[\s-]/g, '');
  const isPhone = PHONE.test(code);

  return code.length >= minLength && /\d/.test(code) && !isPhone;
}

export function maskEntranceCode(note: string): { text: string; hidden: boolean } {
  const minLength = ENTRANCE_WORD.test(note) || CODE_SIGN.test(note) ? 3 : 4;

  const text = note.replace(RUN, (run: string, offset: number) => {
    // 호·동 같은 단위가 바로 붙은 숫자만 남기고, 그 앞에 띄어 쓴 숫자는 따로 본다
    const isUnit = UNIT.test(note.slice(offset + run.length));
    const kept = isUnit ? (/(?:^|\s+)[\d-]+$/.exec(run)?.[0] ?? '') : '';
    const rest = run.slice(0, run.length - kept.length);

    return isCode(rest, minLength) ? `(비밀번호 있음)${kept}` : run;
  });

  return { text, hidden: text !== note };
}
