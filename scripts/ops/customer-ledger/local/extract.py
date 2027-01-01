"""명단(고객 코드) → 이름·번호를 붙인 파일. 결과는 개인정보다 — 쓰고 지운다.

  python -I extract.py --vault <대응표> --in <명단.csv> --out <파일>
"""
import argparse
import csv
import os
import sys
from getpass import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vault as vault_mod  # noqa: E402

# 고객 코드가 든 열의 이름. 둘째는 화면이 내려 주는 명단의 머리글이다(admin-web ledger-csv.ts).
CODE_COLUMNS = ('customer_code', '고객 키')


def attach(src, vault, out) -> int:
    """고객 코드 열이 있는 명단 끝에 name·phone 을 붙인다. 대응표에 없는 코드의 수를 돌려준다."""
    reader = csv.DictReader(src)
    column = next((name for name in CODE_COLUMNS if name in (reader.fieldnames or [])), None)
    if column is None:
        raise ValueError('명단에 고객 코드 열이 없다 — 머리글이 다음 중 하나여야 한다: ' + ', '.join(CODE_COLUMNS))
    writer = csv.DictWriter(out, fieldnames=[*reader.fieldnames, 'name', 'phone'], lineterminator='\n')
    writer.writeheader()
    missing = 0
    for row in reader:
        entry = vault.get(row[column])
        if entry is None:
            missing += 1
        writer.writerow({**row, 'name': entry['name'] if entry else '', 'phone': entry['phone'] if entry else ''})
    return missing


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--vault', required=True)
    ap.add_argument('--in', dest='src', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    try:
        vault = vault_mod.Vault.open(args.vault, os.environ.get('LEDGER_PASSPHRASE') or getpass('대응표 암호: '))
    except vault_mod.WrongPassphrase as error:
        sys.exit(str(error))
    os.umask(0o077)
    with open(args.src, encoding='utf-8-sig', newline='') as src, open(args.out, 'w', encoding='utf-8-sig', newline='') as out:
        missing = attach(src, vault, out)
    print(f'끝. 대응표에 없는 코드 {missing:,}개(빈 칸으로 둠). {args.out} 은 개인정보다 — 쓰고 지울 것.')


if __name__ == '__main__':
    main()
