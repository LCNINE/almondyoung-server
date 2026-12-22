"""회원 파일(회원 id·이름·번호) → 대응표에 회원을 넣고, 이름·번호 없는 짝 파일(고객 코드 ↔ 회원 id)을 만든다. 서버에 붙지 않는다.

  python -I link_members.py --members <회원 파일> --vault <대응표> --forget <지울 코드 파일> --out <links.csv>

회원 파일은 서버 쪽 스크립트가 레포 밖에 만든다. 이 스크립트가 읽고 지운다 — 성공해도, 실패해도, 거절해도.
회원 파일도 24시간보다 오래면 받지 않는다 — 영구 삭제 전에 뽑아 둔 파일로 돌리면 지운 회원의 짝·연락처가 되살아난다.
회원을 넣기 전에 지울 코드부터 정리한다. 화면에는 건수만 찍는다.
대응표는 이미 있어야 한다 — 새 대응표는 새 비밀 키라 이미 실은 줄의 코드와 어긋난다.
"""
import argparse
import csv
import os
import re
import sys
import time
from getpass import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import customer_code  # noqa: E402
import forget as forget_mod  # noqa: E402
import phone as phone_mod  # noqa: E402
import vault as vault_mod  # noqa: E402

SHARED_LIMIT = 4
MEMBERS_HEADER = ['user_id', 'name', 'phone']
LINKS_HEADER = ['customer_code', 'user_id']
# 짝 파일은 서버로 간다 — 칸이 밀려 이름·번호가 회원 id 자리에 들지 않게 모양을 본다
USER_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


class StaleMembersFile(Exception):
    pass


def check_fresh(path: str, now: float | None = None) -> None:
    if (time.time() if now is None else now) - os.path.getmtime(path) > forget_mod.MAX_AGE_SECONDS:
        raise StaleMembersFile('회원 파일이 24시간보다 오래됐다 — 다시 뽑을 것')


def read_members(path: str, now: float | None = None) -> list[dict]:
    """머리글이 user_id,name,phone 이 아니거나 줄의 모양이 틀리면 ValueError(줄 번호만 — 값은 찍지 않는다)."""
    check_fresh(path, now)
    found, seen = [], set()
    with open(path, encoding='utf-8', newline='') as f:
        reader = csv.reader(f)
        if next(reader, None) != MEMBERS_HEADER:
            raise ValueError('회원 파일의 머리글이 user_id,name,phone 이 아니다')
        for number, row in enumerate(reader, start=2):
            if len(row) != len(MEMBERS_HEADER) or not USER_ID.match(row[0]) or row[0] in seen:
                raise ValueError(f'회원 파일 {number}번째 줄의 모양이 틀렸다(칸 수·회원 id 모양·같은 회원 id 두 번)')
            seen.add(row[0])
            found.append(dict(zip(MEMBERS_HEADER, row)))
    return found


def build_links(members, vault) -> tuple[list[tuple[str, str]], dict]:
    """members: {'user_id','name','phone'} 들. (코드, 회원 id) 목록(회원 id 순)과 stats.
    번호를 못 읽는 회원은 no_phone. 한 코드에 회원이 SHARED_LIMIT 이상이면 그 회원들은 짝도 대응표도 없다.
    같은 코드의 회원이 여럿이면 한 고객으로 합친다 — 대응표의 이름은 회원 id 가 가장 앞선 회원의 것."""
    stats = {'members': 0, 'no_phone': 0, 'shared_codes_skipped': 0, 'shared_members_skipped': 0, 'links': 0, 'added_to_vault': 0}
    by_code: dict = {}
    for member in sorted(members, key=lambda m: m['user_id']):
        stats['members'] += 1
        number = phone_mod.normalize(member['phone'])
        if not number:
            stats['no_phone'] += 1
            continue
        by_code.setdefault(customer_code.customer_code(vault.key, number), []).append((member, number))
    links = []
    for code, group in by_code.items():
        if len(group) >= SHARED_LIMIT:
            stats['shared_codes_skipped'] += 1
            stats['shared_members_skipped'] += len(group)
            continue
        for member, number in group:
            try:
                added = vault.put_member(code, member['name'], number)
            except ValueError:
                # 대응표의 오류 문구에는 코드가 들어 있다 — 화면에 코드를 찍지 않는다
                raise ValueError('한 고객 코드가 서로 다른 번호에서 나왔다 — 짝을 만들지 말고 원인을 볼 것') from None
            stats['added_to_vault'] += added
            links.append((code, member['user_id']))
    links.sort(key=lambda link: link[1])
    stats['links'] = len(links)
    return links, stats


def run(members_path: str, vault, out_path: str, now: float | None = None) -> dict:
    """짝 파일은 대응표가 저장된 뒤에만 나타난다 — 풀 수 없는 코드가 든 파일이 남지 않게.
    회원 파일은 성공해도 실패해도 지운다."""
    tmp = out_path + '.tmp'
    try:
        links, stats = build_links(read_members(members_path, now), vault)
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as out:
            writer = csv.writer(out, lineterminator='\n')
            writer.writerow(LINKS_HEADER)
            writer.writerows(links)
        vault.save()
        os.replace(tmp, out_path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    finally:
        remove_members(members_path)
    return stats


def remove_members(path: str) -> None:
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def main() -> None:
    ap = argparse.ArgumentParser()
    for name in ('members', 'vault', 'forget', 'out'):
        ap.add_argument('--' + name, required=True)
    args = ap.parse_args()
    try:
        if not os.path.exists(args.vault):
            sys.exit('대응표가 없다: ' + args.vault + ' — 새 대응표는 새 비밀 키라 이미 실은 줄과 어긋난다. 그만둔다')
        try:
            check_fresh(args.members)  # 대응표를 열기 전에
            forget_rows = forget_mod.read_forget_list(args.forget)
            vault = vault_mod.Vault.open(args.vault, os.environ.get('LEDGER_PASSPHRASE') or getpass('대응표 암호: '))
            forgotten = forget_mod.apply(vault, forget_rows)
            stats = run(args.members, vault, args.out)
        except FileNotFoundError as error:
            sys.exit('파일이 없다: ' + str(error.filename))
        except (StaleMembersFile, forget_mod.StaleForgetList, ValueError, vault_mod.WrongPassphrase) as error:
            sys.exit(str(error))
    finally:
        remove_members(args.members)
    print(f"회원 {stats['members']:,} · 번호를 못 읽음 {stats['no_phone']:,} · 번호를 넷 이상이 함께 써서 뺀 코드 {stats['shared_codes_skipped']:,}개(회원 {stats['shared_members_skipped']:,})")
    print(f"짝 {stats['links']:,} · 대응표에 새로 넣은 회원 {stats['added_to_vault']:,} · 정리로 지운 사람 {forgotten:,} · 대응표 {len(vault):,}명")


if __name__ == '__main__':
    main()
