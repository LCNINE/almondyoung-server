"""받은 주문 파일(암호 걸린 .xls) → 대응표 + 이름·번호 없는 줄 파일. 서버에 붙지 않는다.

  python -I prepare.py --months <폴더> --sellers <sellers.json> --vault <대응표> --out <lines.csv>

풀린 원본은 메모리에만 둔다. 화면에는 줄 수만 찍는다.
"""
import argparse
import csv
import glob
import io
import json
import os
import sys
from getpass import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import customer_code  # noqa: E402
import rows  # noqa: E402
import vault as vault_mod  # noqa: E402

COLUMNS = ['source_line_no', 'customer_code', 'order_no', 'channel', 'ordered_on', 'product_name', 'qty', 'amount']


def write_lines(raw_rows, sellers: dict, vault, out) -> dict:
    writer = csv.DictWriter(out, fieldnames=COLUMNS, lineterminator='\n')
    writer.writeheader()
    stats = {'read': 0, 'loaded': 0, 'by_channel': {}}
    codes = set()
    for raw in raw_rows:
        stats['read'] += 1
        line = rows.select(raw, sellers)
        if line is None:
            continue
        code = customer_code.customer_code(vault.key, line['phone'])
        vault.put(code, line['name'], line['phone'], line['ordered_on'])
        writer.writerow({**{c: line[c] for c in COLUMNS if c != 'customer_code'}, 'customer_code': code})
        codes.add(code)
        stats['loaded'] += 1
        stats['by_channel'][line['channel']] = stats['by_channel'].get(line['channel'], 0) + 1
    stats['customers'] = len(codes)
    return stats


def read_month(path: str, file_password: str):
    import msoffcrypto
    import xlrd

    plain = io.BytesIO()
    with open(path, 'rb') as f:
        office = msoffcrypto.OfficeFile(f)
        office.load_key(password=file_password)
        office.decrypt(plain)
    book = xlrd.open_workbook(file_contents=plain.getvalue())
    sheet = book.sheet_by_index(0)

    def text(cell):
        if cell.ctype == xlrd.XL_CELL_DATE:
            return xlrd.xldate_as_datetime(cell.value, book.datemode).strftime('%Y-%m-%d %H:%M:%S')
        if cell.ctype == xlrd.XL_CELL_NUMBER and float(cell.value).is_integer():
            return str(int(cell.value))
        return str(cell.value).strip()

    head = [text(c) for c in sheet.row(0)]
    for i in range(1, sheet.nrows):
        yield dict(zip(head, (text(c) for c in sheet.row(i))))


def main() -> None:
    ap = argparse.ArgumentParser()
    for name in ('months', 'sellers', 'vault', 'out'):
        ap.add_argument('--' + name, required=True)
    args = ap.parse_args()
    with open(args.sellers, encoding='utf-8') as f:
        sellers = json.load(f)
    if set(sellers.values()) - {'market', 'legacy-mall'}:
        sys.exit('sellers 의 값은 market 또는 legacy-mall 이어야 한다')
    passphrase = os.environ.get('LEDGER_PASSPHRASE') or getpass('대응표 암호: ')
    if os.path.exists(args.vault):
        vault = vault_mod.Vault.open(args.vault, passphrase)
    else:
        if input(f'대응표가 없다. {args.vault} 에 새로 만들까? 새 대응표는 새 비밀 키를 쓴다 — 이미 실은 줄이 있으면 코드가 어긋난다 [y/N] ') != 'y':
            sys.exit('그만둔다')
        vault = vault_mod.Vault.create(args.vault, passphrase)
    file_password = os.environ.get('LEDGER_FILE_PASSWORD') or getpass('받은 파일의 암호: ')
    files = sorted(glob.glob(os.path.join(args.months, '*.xls')))
    if not files:
        sys.exit('파일이 없다: ' + args.months)
    os.umask(0o077)
    with open(args.out, 'w', encoding='utf-8', newline='') as out:
        stats = write_lines((row for path in files for row in read_month(path, file_password)), sellers, vault, out)
    vault.save()
    print(f"파일 {len(files)}개 · 읽은 줄 {stats['read']:,} · 실은 줄 {stats['loaded']:,} · 고객 {stats['customers']:,} · 채널별 {stats['by_channel']} · 대응표 {len(vault):,}명")


if __name__ == '__main__':
    main()
