"""받은 주문 파일(암호 걸린 .xls) → 대응표 + 이름·번호 없는 줄 파일. 서버에 붙지 않는다.

  python -I prepare.py --months <폴더> --sellers <sellers.json> --vault <대응표> --out <lines.csv> --forget <지울 코드 파일>

풀린 원본은 메모리에만 둔다. 화면에는 줄 수만 찍는다.
줄을 읽기 전에 지울 코드부터 정리한다 — 옛 파일을 다시 돌려도 지운 사람이 대응표에 되살아나지 않게.
대응표를 새로 만들 때도 지울 코드 파일은 준다(머리글만 있는 빈 목록).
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
import forget as forget_mod  # noqa: E402
import rows  # noqa: E402
import vault as vault_mod  # noqa: E402

COLUMNS = ['source_line_no', 'customer_code', 'order_no', 'channel', 'ordered_on', 'product_name', 'qty', 'amount']


def write_lines(raw_rows, sellers: dict, vault, out) -> dict:
    writer = csv.DictWriter(out, fieldnames=COLUMNS, lineterminator='\n')
    writer.writeheader()
    stats = {'read': 0, 'loaded': 0, 'by_channel': {}, 'skipped': {}, 'via_receiver': 0}
    codes = set()
    seen_sellers = set()
    for raw in raw_rows:
        stats['read'] += 1
        seen_sellers.add(raw.get('판매처명') or '')
        line, reason = rows.classify(raw, sellers)
        if line is None:
            stats['skipped'][reason] = stats['skipped'].get(reason, 0) + 1
            continue
        if line['via'] == 'receiver':
            stats['via_receiver'] += 1
        code = customer_code.customer_code(vault.key, line['phone'])
        vault.put(code, line['name'], line['phone'], line['ordered_on'])
        writer.writerow({**{c: line[c] for c in COLUMNS if c != 'customer_code'}, 'customer_code': code})
        codes.add(code)
        stats['loaded'] += 1
        stats['by_channel'][line['channel']] = stats['by_channel'].get(line['channel'], 0) + 1
    stats['customers'] = len(codes)
    stats['unused_sellers'] = sorted(set(sellers) - seen_sellers)
    return stats


def run(raw_rows, sellers: dict, vault, out_path: str, forget_rows) -> dict:
    """줄 파일은 대응표가 저장된 뒤에만 나타난다 — 풀 수 없는 코드가 든 파일이 남지 않게.
    줄을 읽기 전에 지울 코드를 정리한다. 지운 사람의 옛 줄은 줄 파일에는 그대로 남고 대응표에만 들지 않는다."""
    forgotten = forget_mod.apply(vault, forget_rows)
    tmp = out_path + '.tmp'
    try:
        with open(tmp, 'w', encoding='utf-8', newline='') as out:
            stats = write_lines(raw_rows, sellers, vault, out)
        vault.save()
        os.replace(tmp, out_path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    stats['forgotten'] = forgotten
    return stats


def new_passphrase(ask) -> str:
    first = ask('새 대응표 암호: ')
    if not first or first != ask('한 번 더: '):
        sys.exit('암호가 비었거나 두 번이 다르다 — 그만둔다')
    return first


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
    for name in ('months', 'sellers', 'vault', 'out', 'forget'):
        ap.add_argument('--' + name, required=True)
    args = ap.parse_args()
    with open(args.sellers, encoding='utf-8') as f:
        sellers = json.load(f)
    if set(sellers.values()) - {'market', 'legacy-mall'}:
        sys.exit('sellers 의 값은 market 또는 legacy-mall 이어야 한다')
    try:
        forget_rows = forget_mod.read_forget_list(args.forget)
    except (forget_mod.StaleForgetList, ValueError) as error:
        sys.exit(str(error))
    if os.path.exists(args.vault):
        try:
            vault = vault_mod.Vault.open(args.vault, os.environ.get('LEDGER_PASSPHRASE') or getpass('대응표 암호: '))
        except vault_mod.WrongPassphrase as error:
            sys.exit(str(error))
    else:
        if input(f'대응표가 없다. {args.vault} 에 새로 만들까? 새 대응표는 새 비밀 키를 쓴다 — 이미 실은 줄이 있으면 코드가 어긋난다 [y/N] ') != 'y':
            sys.exit('그만둔다')
        vault = vault_mod.Vault.create(args.vault, os.environ.get('LEDGER_PASSPHRASE') or new_passphrase(getpass))
    file_password = os.environ.get('LEDGER_FILE_PASSWORD') or getpass('받은 파일의 암호: ')
    files = sorted(glob.glob(os.path.join(args.months, '*.xls')))
    if not files:
        sys.exit('파일이 없다: ' + args.months)
    os.umask(0o077)
    stats = run((row for path in files for row in read_month(path, file_password)), sellers, vault, args.out, forget_rows)
    print(f"파일 {len(files)}개 · 읽은 줄 {stats['read']:,} · 실은 줄 {stats['loaded']:,} · 고객 {stats['customers']:,} · 채널별 {stats['by_channel']} · 대응표 {len(vault):,}명")
    print(f"빠진 줄 — 싣지 않는 판매처 {stats['skipped'].get('seller', 0):,} · 출고불가능 {stats['skipped'].get('unshippable', 0):,} · 이름·번호 없음 {stats['skipped'].get('no-person', 0):,} · 상품 이름·주문 번호에 이름·번호가 섞임 {stats['skipped'].get('pii-in-text', 0):,}")
    print(f"실은 줄 가운데 수령자 기준 {stats['via_receiver']:,}")
    if stats['unused_sellers']:
        print(f"⚠ sellers 에 적었지만 한 줄도 없는 판매처 {len(stats['unused_sellers'])}개 — 이름을 다시 볼 것(화면에 이름을 찍지 않는다)")
    print(f"정리로 지운 사람 {stats['forgotten']:,}")


if __name__ == '__main__':
    main()
