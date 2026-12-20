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


def attach(src, vault, out) -> int:
    """`customer_code` 열 옆에 name·phone 을 붙인다. 대응표에 없는 코드의 수를 돌려준다."""
    reader = csv.DictReader(src)
    if 'customer_code' not in (reader.fieldnames or []):
        raise ValueError('명단에 customer_code 열이 없다')
    writer = csv.DictWriter(out, fieldnames=[*reader.fieldnames, 'name', 'phone'], lineterminator='\n')
    writer.writeheader()
    missing = 0
    for row in reader:
        entry = vault.get(row['customer_code'])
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
