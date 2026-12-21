"""지울 코드 파일 → 대응표에서 이름·번호를 지우고 지운 표시를 남긴다. 서버에 붙지 않는다.

  python -I forget.py --vault <대응표> --codes <지울 코드 파일>

지울 코드 파일은 서버 쪽 스크립트가 만든다(코드·날짜·사유뿐, 이름·번호 없음). 화면에는 건수만 찍는다.
"""
import argparse
import csv
import os
import re
import sys
import time
from datetime import date, timedelta
from getpass import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vault as vault_mod  # noqa: E402

HEADER = ['customer_code', 'forget_on', 'reason']
CODE = re.compile(r'^C-[A-Z2-7]{12}$')
DAY = re.compile(r'^\d{4}-\d{2}-\d{2}$')
MAX_AGE_SECONDS = 24 * 3600


class StaleForgetList(Exception):
    pass


def read_forget_list(path: str, now: float | None = None) -> list[tuple[str, str]]:
    """(코드, forget_on) 목록. 머리글이 customer_code,forget_on,reason 이 아니거나 코드·날짜 모양이 틀리면 ValueError.
    파일 수정 시각이 24시간보다 오래면 StaleForgetList — 오래된 목록으로 정리했다고 넘어가지 않게.
    forget_on 이 로컬 오늘 + 1일보다 늦어도 ValueError — 미래 날짜의 표시는 그 코드를 영영 대응표에 못 들어오게 하고 되돌릴 길이 없다."""
    now = time.time() if now is None else now
    if now - os.path.getmtime(path) > MAX_AGE_SECONDS:
        raise StaleForgetList('지울 코드 파일이 24시간보다 오래됐다 — 다시 뽑을 것')
    latest = (date.fromtimestamp(now) + timedelta(days=1)).isoformat()
    found = []
    with open(path, encoding='utf-8', newline='') as f:
        reader = csv.reader(f)
        if next(reader, None) != HEADER:
            raise ValueError('지울 코드 파일의 머리글이 customer_code,forget_on,reason 이 아니다')
        for number, row in enumerate(reader, start=2):
            if len(row) != len(HEADER) or not CODE.match(row[0]) or not _is_day(row[1]):
                raise ValueError(f'지울 코드 파일 {number}번째 줄의 모양이 틀렸다')
            if row[1] > latest:
                raise ValueError(f'지울 코드 파일 {number}번째 줄의 날짜가 내일보다 늦다')
            found.append((row[0], row[1]))
    return found


def _is_day(text: str) -> bool:
    if not DAY.match(text):
        return False
    try:
        date.fromisoformat(text)
    except ValueError:
        return False
    return True


def apply(vault, rows) -> int:
    """목록의 코드마다 지운 표시를 남긴다. 이름·번호를 지운 수를 돌려준다."""
    return sum(1 for code, forget_on in rows if vault.forget(code, forget_on))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--vault', required=True)
    ap.add_argument('--codes', required=True)
    args = ap.parse_args()
    if not os.path.isfile(args.codes):
        sys.exit(f'지울 코드 파일이 없다: {args.codes}')
    try:
        rows = read_forget_list(args.codes)
        vault = vault_mod.Vault.open(args.vault, os.environ.get('LEDGER_PASSPHRASE') or getpass('대응표 암호: '))
    except (StaleForgetList, ValueError, vault_mod.WrongPassphrase) as error:
        sys.exit(str(error))
    removed = apply(vault, rows)
    vault.save()
    print(f'지울 코드 {len(rows):,}개 · 정리로 지운 사람 {removed:,} · 대응표 {len(vault):,}명 · 지운 표시 {vault.forgotten_count():,}개')


if __name__ == '__main__':
    main()
