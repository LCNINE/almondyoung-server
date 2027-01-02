"""로컬 도구 테스트. 값은 전부 지어낸 것이다. 실행: python3 -m unittest -v"""
import base64
import csv
import io
import json
import os
import tempfile
import unittest
from datetime import datetime
from unittest import mock

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import customer_code
import extract
import forget
import link_members
import phone
import prepare
import rows
import vault

SELLERS = {'acme-market 스토어': 'market', 'acme 옛몰': 'legacy-mall'}
CODE = 'C-AAAAAAAAAAAA'


def raw(**over):
    base = {
        '일련번호': '100001', '주문일자': '2024-03-05 10:11:12', '판매처명': 'acme-market 스토어', '판매처주문번호': 'A-1',
        '주문자': '가게 1', '주문자휴대폰': '010-0000-0001', '주문자전화번호': '', '수령자': '받는이', '수령자휴대폰': '010-0000-0002',
        '상품명(상품미매칭시 판매처상품명)': '테이프 A', '판매처상품명': '마켓 테이프 A', '주문수량': '2', '주문금액': '12,000', '출고여부': '출고완료',
    }
    base.update(over)
    return base


class PhoneTest(unittest.TestCase):
    def test_normalize_formats(self):
        for value in ('010-0000-0001', '+82 10 0000 0001', '8210 0000 0001', '01000000001'):
            self.assertEqual(phone.normalize(value), '01000000001')

    def test_normalize_restores_dropped_leading_zero(self):
        # 숫자 셀로 저장돼 앞자리 0 이 사라진 휴대폰 번호
        self.assertEqual(phone.normalize('1000000001'), '01000000001')

    def test_normalize_handles_country_code_with_zero(self):
        self.assertEqual(phone.normalize('+82 010-0000-0001'), '01000000001')

    def test_normalize_rejects_two_numbers_in_one_cell(self):
        self.assertEqual(phone.normalize('010-0000-0001 / 010-0000-0002'), '')

    def test_normalize_rejects(self):
        for value in ('', '010-****-0001', '0101111111', '050712345678', '1234567890', '0211111111'):
            self.assertEqual(phone.normalize(value), '')


class CodeTest(unittest.TestCase):
    def test_code_is_stable_across_formats(self):
        key = b'k' * 32
        self.assertEqual(
            customer_code.customer_code(key, phone.normalize('010-0000-0001')),
            customer_code.customer_code(key, phone.normalize('+82 10 0000 0001')),
        )
        self.assertRegex(customer_code.customer_code(key, '01000000001'), r'^C-[A-Z2-7]{12}$')
        self.assertNotEqual(customer_code.customer_code(key, '01000000001'), customer_code.customer_code(b'j' * 32, '01000000001'))


class VaultTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, 'vault.bin')

    def tearDown(self):
        self.dir.cleanup()

    def test_vault_roundtrip(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
        v.save()
        again = vault.Vault.open(self.path, 'pw')
        self.assertEqual(again.key, v.key)
        self.assertEqual(len(again.key), 32)
        self.assertEqual(again.get('C-AAAAAAAAAAAA'), {'name': '가게1', 'phone': '01000000001', 'last_order_on': '2024-03-05'})
        self.assertIsNone(again.get('C-BBBBBBBBBBBB'))

    def test_file_does_not_contain_plain_values(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
        v.save()
        with open(self.path, 'rb') as f:
            blob = f.read()
        self.assertNotIn(b'01000000001', blob)
        self.assertNotIn('가게1'.encode(), blob)

    def test_wrong_passphrase_keeps_file(self):
        vault.Vault.create(self.path, 'pw').save()
        with open(self.path, 'rb') as f:
            before = f.read()
        with self.assertRaises(vault.WrongPassphrase):
            vault.Vault.open(self.path, 'nope')
        with open(self.path, 'rb') as f:
            self.assertEqual(f.read(), before)

    def test_save_is_atomic(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
        v.save()
        v.put('C-BBBBBBBBBBBB', '가게2', '01000000002', '2024-04-01')
        with mock.patch('os.replace', side_effect=OSError('디스크 오류')):
            with self.assertRaises(OSError):
                v.save()
        kept = vault.Vault.open(self.path, 'pw')
        self.assertIsNotNone(kept.get('C-AAAAAAAAAAAA'))
        self.assertIsNone(kept.get('C-BBBBBBBBBBBB'))

    def test_create_persists_key_immediately(self):
        made = vault.Vault.create(self.path, 'pw')
        self.assertEqual(vault.Vault.open(self.path, 'pw').key, made.key)

    def test_put_refuses_code_collision(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
        with self.assertRaises(ValueError):
            v.put('C-AAAAAAAAAAAA', '가게2', '01000000002', '2024-03-06')

    def test_put_keeps_latest_order(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put('C-AAAAAAAAAAAA', '새이름', '01000000001', '2025-01-01')
        v.put('C-AAAAAAAAAAAA', '옛이름', '01000000001', '2024-01-01')
        self.assertEqual(v.get('C-AAAAAAAAAAAA')['name'], '새이름')
        self.assertEqual(v.get('C-AAAAAAAAAAAA')['last_order_on'], '2025-01-01')

    def test_forget_removes_entry_and_blocks_old_orders(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put(CODE, '가', '01000000001', '2020-03-01')
        self.assertTrue(v.forget(CODE, '2020-03-01'))
        self.assertIsNone(v.get(CODE))
        self.assertEqual((len(v), v.forgotten_count()), (0, 1))
        v.put(CODE, '가', '01000000001', '2020-03-01')
        self.assertIsNone(v.get(CODE))  # 옛 주문은 못 되살린다
        v.put(CODE, '가', '01000000001', '2026-12-05')
        self.assertEqual(v.get(CODE)['last_order_on'], '2026-12-05')

    def test_forget_keeps_someone_who_ordered_later(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put(CODE, '가', '01000000001', '2026-12-05')
        self.assertFalse(v.forget(CODE, '2026-12-01'))
        self.assertIsNotNone(v.get(CODE))
        self.assertEqual(v.forgotten_count(), 1)

    def test_forget_marks_unknown_code(self):
        # 대응표에 없던 코드도 표시는 남는다 → 뒤의 옛 주문 put 이 무시된다
        v = vault.Vault.create(self.path, 'pw')
        self.assertFalse(v.forget(CODE, '2021-06-30'))
        self.assertEqual(v.forgotten_count(), 1)
        v.put(CODE, '가', '01000000001', '2021-06-30')
        self.assertIsNone(v.get(CODE))
        v.put(CODE, '가', '01000000001', '2021-07-01')
        self.assertIsNotNone(v.get(CODE))

    def test_forget_keeps_the_later_mark(self):
        v = vault.Vault.create(self.path, 'pw')
        v.forget(CODE, '2022-05-01')
        v.forget(CODE, '2021-01-01')
        v.put(CODE, '가', '01000000001', '2022-05-01')
        self.assertIsNone(v.get(CODE))
        self.assertEqual(v.forgotten_count(), 1)

    def test_forget_removes_member_only_entry(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put_member(CODE, '나', '01000000001')
        self.assertTrue(v.forget(CODE, '2026-12-01'))
        self.assertIsNone(v.get(CODE))

    def test_forgotten_survives_save_and_open(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put(CODE, '가', '01000000001', '2020-03-01')
        v.forget(CODE, '2020-03-01')
        v.save()
        again = vault.Vault.open(self.path, 'pw')
        self.assertEqual((len(again), again.forgotten_count()), (0, 1))
        again.put(CODE, '가', '01000000001', '2020-03-01')
        self.assertIsNone(again.get(CODE))

    def test_opens_file_without_forgotten_field(self):
        # 지운 표시 칸이 생기기 전에 만든 파일 그대로
        key, salt, nonce = os.urandom(32), os.urandom(16), os.urandom(12)
        plain = json.dumps({
            'key': base64.b64encode(key).decode(),
            'entries': {CODE: {'name': '가', 'phone': '01000000001', 'last_order_on': '2024-03-05'}},
        }, ensure_ascii=False).encode()
        with open(self.path, 'wb') as f:
            f.write(vault.MAGIC + salt + nonce + AESGCM(vault._derive('pw', salt)).encrypt(nonce, plain, vault.MAGIC))
        old = vault.Vault.open(self.path, 'pw')
        self.assertEqual(old.key, key)
        self.assertEqual(old.get(CODE)['phone'], '01000000001')
        self.assertEqual(old.forgotten_count(), 0)
        old.save()
        self.assertEqual(vault.Vault.open(self.path, 'pw').get(CODE)['last_order_on'], '2024-03-05')

    def test_put_member_adds_and_clears_mark(self):
        v = vault.Vault.create(self.path, 'pw')
        v.forget(CODE, '2026-12-01')
        self.assertTrue(v.put_member(CODE, '나', '01000000001'))
        self.assertEqual(v.get(CODE), {'name': '나', 'phone': '01000000001', 'last_order_on': ''})
        self.assertEqual(v.forgotten_count(), 0)

    def test_put_member_keeps_existing_entry(self):
        # 주문으로 든 이름을 덮지 않는다
        v = vault.Vault.create(self.path, 'pw')
        v.put(CODE, '가', '01000000001', '2024-03-05')
        self.assertFalse(v.put_member(CODE, '나', '01000000001'))
        self.assertEqual(v.get(CODE), {'name': '가', 'phone': '01000000001', 'last_order_on': '2024-03-05'})

    def test_put_member_refuses_other_phone(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put(CODE, '가', '01000000001', '2024-03-05')
        v.forget(CODE, '2024-01-01')
        with self.assertRaises(ValueError):
            v.put_member(CODE, '나', '01000000002')
        self.assertEqual(v.get(CODE)['name'], '가')
        self.assertEqual(v.forgotten_count(), 1)

    def test_order_after_member_takes_the_order_date(self):
        v = vault.Vault.create(self.path, 'pw')
        v.put_member(CODE, '나', '01000000001')
        v.put(CODE, '가', '01000000001', '2024-03-05')
        self.assertEqual(v.get(CODE)['last_order_on'], '2024-03-05')


class ForgetTest(unittest.TestCase):
    HEAD = 'customer_code,forget_on,reason\n'

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, 'forget.csv')

    def tearDown(self):
        self.dir.cleanup()

    def write(self, text):
        with open(self.path, 'w', encoding='utf-8', newline='') as f:
            f.write(text)

    def test_read_forget_list(self):
        self.write(self.HEAD + 'C-AAAAAAAAAAAA,2026-12-01,member-deleted\nC-BBBBBBBBBBBB,2021-12-20,five-years\n')
        self.assertEqual(forget.read_forget_list(self.path), [('C-AAAAAAAAAAAA', '2026-12-01'), ('C-BBBBBBBBBBBB', '2021-12-20')])

    def test_read_forget_list_accepts_empty_list(self):
        self.write(self.HEAD)
        self.assertEqual(forget.read_forget_list(self.path), [])

    def test_read_forget_list_rejects_stale_file(self):
        self.write(self.HEAD)
        mtime = os.path.getmtime(self.path)
        self.assertEqual(forget.read_forget_list(self.path, now=mtime + 24 * 3600), [])
        with self.assertRaises(forget.StaleForgetList):
            forget.read_forget_list(self.path, now=mtime + 24 * 3600 + 1)

    def test_read_forget_list_rejects_bad_header_and_shapes(self):
        for text in (
            '',
            'customer_code,forget_on\n',
            'code,forget_on,reason\n',
            self.HEAD + 'C-aaaaaaaaaaaa,2026-12-01,member-deleted\n',
            self.HEAD + 'C-AAAAAAAAAAA1,2026-12-01,member-deleted\n',
            self.HEAD + 'u:member-1,2026-12-01,member-deleted\n',
            self.HEAD + 'C-AAAAAAAAAAAA,2026-12-1,member-deleted\n',
            self.HEAD + 'C-AAAAAAAAAAAA,2026-13-01,member-deleted\n',
            self.HEAD + 'C-AAAAAAAAAAAA,2026/12/01,member-deleted\n',
            self.HEAD + 'C-AAAAAAAAAAAA,2026-12-01\n',
            self.HEAD + 'C-AAAAAAAAAAAA,2026-12-01,member-deleted\n\n',
        ):
            self.write(text)
            with self.assertRaises(ValueError, msg=repr(text)):
                forget.read_forget_list(self.path)

    def test_read_forget_list_rejects_far_future_day(self):
        # 미래 날짜의 표시는 그 코드를 영영 대응표에 못 들어오게 한다 — 오늘 + 1일까지만 받는다
        now = datetime(2026, 12, 21, 12).timestamp()
        self.write(self.HEAD + CODE + ',2026-12-22,member-deleted\n')
        os.utime(self.path, (now, now))
        self.assertEqual(forget.read_forget_list(self.path, now=now), [(CODE, '2026-12-22')])
        self.write(self.HEAD + CODE + ',2026-12-21,member-deleted\n' + CODE + ',2026-12-23,member-deleted\n')
        os.utime(self.path, (now, now))
        with self.assertRaisesRegex(ValueError, '3번째') as caught:
            forget.read_forget_list(self.path, now=now)
        self.assertNotIn(CODE, str(caught.exception))

    def test_apply_counts_only_removed_people(self):
        v = vault.Vault.create(os.path.join(self.dir.name, 'vault.bin'), 'pw')
        v.put('C-AAAAAAAAAAAA', '가', '01000000001', '2020-03-01')
        v.put('C-BBBBBBBBBBBB', '나', '01000000002', '2026-12-05')
        removed = forget.apply(v, [('C-AAAAAAAAAAAA', '2021-12-20'), ('C-BBBBBBBBBBBB', '2021-12-20'), ('C-CCCCCCCCCCCC', '2026-12-01')])
        self.assertEqual(removed, 1)
        self.assertEqual((len(v), v.forgotten_count()), (1, 3))

    def test_main_exits_with_one_line_when_codes_file_is_missing(self):
        missing = os.path.join(self.dir.name, 'none.csv')
        with mock.patch('sys.argv', ['forget.py', '--vault', os.path.join(self.dir.name, 'vault.bin'), '--codes', missing]), \
                self.assertRaises(SystemExit) as caught:
            forget.main()
        self.assertEqual(caught.exception.code, f'지울 코드 파일이 없다: {missing}')

    def test_main_forgets_and_saves(self):
        vault_path = os.path.join(self.dir.name, 'vault.bin')
        v = vault.Vault.create(vault_path, 'pw')
        v.put(CODE, '가', '01000000001', '2020-03-01')
        v.save()
        self.write(self.HEAD + CODE + ',2021-12-20,five-years\n')
        out = io.StringIO()
        with mock.patch('sys.argv', ['forget.py', '--vault', vault_path, '--codes', self.path]), \
                mock.patch.dict(os.environ, {'LEDGER_PASSPHRASE': 'pw'}), mock.patch('sys.stdout', out):
            forget.main()
        again = vault.Vault.open(vault_path, 'pw')
        self.assertEqual((len(again), again.forgotten_count()), (0, 1))
        for secret in ('가', '01000000001', CODE):
            self.assertNotIn(secret, out.getvalue())
        self.assertIn('1', out.getvalue())

    def test_main_refuses_stale_list_without_touching_vault(self):
        vault_path = os.path.join(self.dir.name, 'vault.bin')
        v = vault.Vault.create(vault_path, 'pw')
        v.put(CODE, '가', '01000000001', '2020-03-01')
        v.save()
        self.write(self.HEAD + CODE + ',2021-12-20,five-years\n')
        old = os.path.getmtime(self.path) - 24 * 3600 - 60
        os.utime(self.path, (old, old))
        with mock.patch('sys.argv', ['forget.py', '--vault', vault_path, '--codes', self.path]), \
                mock.patch.dict(os.environ, {'LEDGER_PASSPHRASE': 'pw'}):
            with self.assertRaises(SystemExit):
                forget.main()
        self.assertIsNotNone(vault.Vault.open(vault_path, 'pw').get(CODE))


class RowsTest(unittest.TestCase):
    def test_select_prefers_orderer(self):
        got = rows.select(raw(), SELLERS)
        self.assertEqual((got['name'], got['phone']), ('가게1', '01000000001'))

    def test_select_uses_orderer_landline_field(self):
        got = rows.select(raw(주문자휴대폰='', 주문자전화번호='010-0000-0003'), SELLERS)
        self.assertEqual(got['phone'], '01000000003')

    def test_select_falls_back_to_receiver(self):
        got = rows.select(raw(주문자='', 주문자휴대폰=''), SELLERS)
        self.assertEqual((got['name'], got['phone']), ('받는이', '01000000002'))

    def test_select_skips(self):
        self.assertIsNone(rows.select(raw(판매처명='다른 브랜드'), SELLERS))
        self.assertIsNone(rows.select(raw(출고여부='출고불가능'), SELLERS))
        self.assertIsNone(rows.select(raw(주문자='파기', 수령자='파기'), SELLERS))
        self.assertIsNone(rows.select(raw(주문자휴대폰='0507-1234-5678', 수령자휴대폰='0507-1234-5679'), SELLERS))

    def test_select_fields(self):
        got = rows.select(raw(), SELLERS)
        self.assertEqual(got['source_line_no'], '100001')
        self.assertEqual(got['order_no'], 'A-1')
        self.assertEqual(got['channel'], 'market')
        self.assertEqual(got['ordered_on'], '2024-03-05')
        self.assertEqual((got['qty'], got['amount']), (2, 12000))
        self.assertEqual(got['product_name'], '테이프 A')
        other = rows.select(raw(**{'상품명(상품미매칭시 판매처상품명)': '', '주문수량': '', '주문금액': 'x'}), SELLERS)
        self.assertEqual((other['product_name'], other['qty'], other['amount']), ('마켓 테이프 A', 1, 0))

    def test_classify_reasons(self):
        self.assertEqual(rows.classify(raw(판매처명='다른 브랜드'), SELLERS), (None, 'seller'))
        self.assertEqual(rows.classify(raw(출고여부='출고불가능'), SELLERS), (None, 'unshippable'))
        self.assertEqual(rows.classify(raw(주문자='파기', 수령자='파기'), SELLERS), (None, 'no-person'))
        line, reason = rows.classify(raw(), SELLERS)
        self.assertEqual((reason, line['via']), ('ok', 'orderer'))
        self.assertEqual(rows.classify(raw(주문자='', 주문자휴대폰=''), SELLERS)[0]['via'], 'receiver')

    def test_phone_inside_product_name_or_order_no_is_refused(self):
        P = '상품명(상품미매칭시 판매처상품명)'
        self.assertEqual(rows.classify(raw(**{P: '테이프 A (연락처 010-0000-0001)'}), SELLERS), (None, 'pii-in-text'))
        self.assertEqual(rows.classify(raw(**{P: '테이프 A 수령 01000000002'}), SELLERS), (None, 'pii-in-text'))
        self.assertEqual(rows.classify(raw(판매처주문번호='A-01000000001'), SELLERS), (None, 'pii-in-text'))

    def test_name_inside_product_name_is_refused(self):
        P = '상품명(상품미매칭시 판매처상품명)'
        self.assertEqual(rows.classify(raw(주문자='홍길동', **{P: '테이프 A 홍길동님 요청'}), SELLERS), (None, 'pii-in-text'))

    def test_zero_amount_line_is_kept(self):
        self.assertEqual(rows.select(raw(주문금액='0'), SELLERS)['amount'], 0)


class PrepareTest(unittest.TestCase):
    def test_lines_csv_has_no_pii(self):
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            out = io.StringIO()
            stats = prepare.write_lines([raw(), raw(일련번호='100002', 판매처명='다른 브랜드')], SELLERS, v, out)
            text = out.getvalue()
        self.assertEqual(text.splitlines()[0], 'source_line_no,customer_code,order_no,channel,ordered_on,product_name,qty,amount')
        for secret in ('가게1', '가게 1', '01000000001', '010-0000-0001', '받는이', '01000000002'):
            self.assertNotIn(secret, text)
        line = next(csv.DictReader(io.StringIO(text)))
        self.assertRegex(line['customer_code'], r'^C-[A-Z2-7]{12}$')
        self.assertEqual(v.get(line['customer_code'])['phone'], '01000000001')
        self.assertEqual((stats['read'], stats['loaded'], stats['customers']), (2, 1, 1))

    def test_stats_explain_what_was_left_out(self):
        sellers = {**SELLERS, '한 줄도 없는 판매처': 'market'}
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            stats = prepare.write_lines(
                [raw(), raw(일련번호='2', 판매처명='다른 브랜드'), raw(일련번호='3', 출고여부='출고불가능'),
                 raw(일련번호='4', 주문자='파기', 수령자='파기'), raw(일련번호='5', 주문자='', 주문자휴대폰='')],
                sellers, v, io.StringIO())
        self.assertEqual(stats['skipped'], {'seller': 1, 'unshippable': 1, 'no-person': 1})
        self.assertEqual(stats['via_receiver'], 1)
        self.assertEqual(stats['unused_sellers'], ['acme 옛몰', '한 줄도 없는 판매처'])

    def test_lines_file_appears_only_after_vault_is_saved(self):
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            out_path = os.path.join(d, 'lines.csv')
            with mock.patch.object(vault.Vault, 'save', side_effect=OSError('디스크 오류')):
                with self.assertRaises(OSError):
                    prepare.run([raw()], SELLERS, v, out_path, [])
            self.assertEqual(os.listdir(d), ['vault.bin'])
            prepare.run([raw()], SELLERS, v, out_path, [])
            self.assertTrue(os.path.exists(out_path))
            with open(out_path, encoding='utf-8') as f:
                code = next(csv.DictReader(f))['customer_code']
            self.assertIsNotNone(vault.Vault.open(os.path.join(d, 'vault.bin'), 'pw').get(code))

    def test_prepare_forgets_before_loading(self):
        with tempfile.TemporaryDirectory() as d:
            vault_path = os.path.join(d, 'vault.bin')
            v = vault.Vault.create(vault_path, 'pw')
            gone = customer_code.customer_code(v.key, '01000000001')
            v.put(gone, '가게1', '01000000001', '2024-03-05')
            v.save()
            out_path = os.path.join(d, 'lines.csv')
            old_line = raw()
            kept_line = raw(일련번호='100002', 주문자='가게 2', 주문자휴대폰='010-0000-0003')
            stats = prepare.run([old_line, kept_line], SELLERS, v, out_path, [(gone, '2024-03-05')])
            with open(out_path, encoding='utf-8') as f:
                codes = [line['customer_code'] for line in csv.DictReader(f)]
            saved = vault.Vault.open(vault_path, 'pw')
        self.assertEqual(stats['forgotten'], 1)
        self.assertEqual((stats['loaded'], stats['customers']), (2, 2))
        self.assertIn(gone, codes)  # 줄 파일에는 그 줄이 그대로 있다
        self.assertIsNone(saved.get(gone))
        self.assertEqual((len(saved), saved.forgotten_count()), (1, 1))

    def test_prepare_keeps_forgotten_customer_who_ordered_again(self):
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            code = customer_code.customer_code(v.key, '01000000001')
            stats = prepare.run([raw(주문일자='2026-12-05 10:00:00')], SELLERS, v, os.path.join(d, 'lines.csv'), [(code, '2021-12-20')])
        self.assertEqual(stats['forgotten'], 0)
        self.assertEqual(v.get(code)['last_order_on'], '2026-12-05')

    def test_prepare_that_dies_while_reading_leaves_vault_file_alone(self):
        def broken():
            yield raw()
            raise RuntimeError('읽다가 죽는다')

        with tempfile.TemporaryDirectory() as d:
            vault_path = os.path.join(d, 'vault.bin')
            v = vault.Vault.create(vault_path, 'pw')
            v.put(CODE, '가', '01000000009', '2024-01-01')
            v.save()
            with open(vault_path, 'rb') as f:
                before = f.read()
            with self.assertRaises(RuntimeError):
                prepare.run(broken(), SELLERS, v, os.path.join(d, 'lines.csv'), [(CODE, '2024-01-01')])
            with open(vault_path, 'rb') as f:
                self.assertEqual(f.read(), before)
            self.assertEqual(os.listdir(d), ['vault.bin'])

    def test_new_passphrase_must_be_typed_twice(self):
        answers = iter(['pw', 'pw'])
        self.assertEqual(prepare.new_passphrase(lambda prompt: next(answers)), 'pw')
        answers = iter(['pw', 'px'])
        with self.assertRaises(SystemExit):
            prepare.new_passphrase(lambda prompt: next(answers))


class LinkMembersTest(unittest.TestCase):
    HEAD = 'user_id,name,phone\n'
    U = ['00000000-0000-4000-8000-00000000000%d' % n for n in range(1, 6)]

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        d = self.dir.name
        self.vault_path = os.path.join(d, 'vault.bin')
        self.members_path = os.path.join(d, 'members.csv')
        self.forget_path = os.path.join(d, 'forget.csv')
        self.out_path = os.path.join(d, 'links.csv')
        self.vault = vault.Vault.create(self.vault_path, 'pw')

    def tearDown(self):
        self.dir.cleanup()

    def code(self, number):
        return customer_code.customer_code(self.vault.key, number)

    def write_members(self, body, head=None):
        with open(self.members_path, 'w', encoding='utf-8', newline='') as f:
            f.write((self.HEAD if head is None else head) + body)

    def write_forget(self, body=''):
        with open(self.forget_path, 'w', encoding='utf-8', newline='') as f:
            f.write('customer_code,forget_on,reason\n' + body)

    def vault_bytes(self):
        with open(self.vault_path, 'rb') as f:
            return f.read()

    def main(self):
        out = io.StringIO()
        argv = ['link_members.py', '--members', self.members_path, '--vault', self.vault_path, '--forget', self.forget_path, '--out', self.out_path]
        with mock.patch('sys.argv', argv), mock.patch.dict(os.environ, {'LEDGER_PASSPHRASE': 'pw'}), mock.patch('sys.stdout', out):
            link_members.main()
        return out.getvalue()

    def test_builds_one_link_per_member_and_merges_shared_phone(self):
        members = [
            {'user_id': 'u3', 'name': '샵 3', 'phone': '01000000002'},
            {'user_id': 'u1', 'name': '샵 1', 'phone': '+82 10-0000-0001'},
            {'user_id': 'u2', 'name': '샵 2', 'phone': '01000000001'},
        ]
        links, stats = link_members.build_links(members, self.vault)
        one, two = self.code('01000000001'), self.code('01000000002')
        self.assertEqual(links, [(one, 'u1'), (one, 'u2'), (two, 'u3')])
        self.assertEqual(stats, {'members': 3, 'no_phone': 0, 'shared_codes_skipped': 0, 'shared_members_skipped': 0, 'links': 3, 'added_to_vault': 2})
        self.assertEqual(self.vault.get(one), {'name': '샵 1', 'phone': '01000000001', 'last_order_on': ''})
        self.assertEqual(self.vault.get(two)['phone'], '01000000002')

    def test_skips_phone_shared_by_four(self):
        members = [{'user_id': 'u%d' % n, 'name': '샵', 'phone': '01000000003'} for n in range(4)]
        links, stats = link_members.build_links(members, self.vault)
        self.assertEqual(links, [])
        self.assertIsNone(self.vault.get(self.code('01000000003')))
        self.assertEqual((stats['shared_codes_skipped'], stats['shared_members_skipped']), (1, 4))
        self.assertEqual((stats['links'], stats['added_to_vault']), (0, 0))

    def test_three_sharing_is_linked(self):
        members = [{'user_id': 'u%d' % n, 'name': '샵', 'phone': '01000000003'} for n in range(3)]
        links, stats = link_members.build_links(members, self.vault)
        code = self.code('01000000003')
        self.assertEqual(links, [(code, 'u0'), (code, 'u1'), (code, 'u2')])
        self.assertEqual((stats['shared_codes_skipped'], stats['shared_members_skipped'], stats['added_to_vault']), (0, 0, 1))
        self.assertIsNotNone(self.vault.get(code))

    def test_unreadable_phone_is_counted_not_linked(self):
        members = [{'user_id': 'u%d' % n, 'name': '샵', 'phone': value} for n, value in enumerate(('', '0505-000-0000', '+1 555 0100'))]
        links, stats = link_members.build_links(members, self.vault)
        self.assertEqual(links, [])
        self.assertEqual((stats['members'], stats['no_phone'], stats['links']), (3, 3, 0))
        self.assertEqual(len(self.vault), 0)

    def test_member_does_not_overwrite_order_name(self):
        code = self.code('01000000001')
        self.vault.put(code, '주문 이름', '01000000001', '2024-03-05')
        links, stats = link_members.build_links([{'user_id': 'u1', 'name': '회원 이름', 'phone': '01000000001'}], self.vault)
        self.assertEqual(links, [(code, 'u1')])
        self.assertEqual(stats['added_to_vault'], 0)
        self.assertEqual(self.vault.get(code), {'name': '주문 이름', 'phone': '01000000001', 'last_order_on': '2024-03-05'})

    def test_name_is_kept_as_written(self):
        link_members.build_links([{'user_id': 'u1', 'name': ' 샵  1 ', 'phone': '01000000001'}], self.vault)
        self.assertEqual(self.vault.get(self.code('01000000001'))['name'], ' 샵  1 ')

    def test_code_collision_error_does_not_show_the_code(self):
        code = self.code('01000000001')
        self.vault.put(code, '가', '01000000009', '2024-03-05')
        with self.assertRaises(ValueError) as caught:
            link_members.build_links([{'user_id': 'u1', 'name': '샵', 'phone': '01000000001'}], self.vault)
        self.assertNotIn(code, str(caught.exception))

    def test_links_file_has_no_pii_and_members_file_is_deleted(self):
        self.write_members(
            self.U[1] + ',"샵, ""둘""",01000000001\n' + self.U[0] + ',샵 하나,+821000000001\n' + self.U[2] + ',샵 셋,010-0000-0002\n' + self.U[3] + ',번호 없음,\n')
        stats = link_members.run(self.members_path, self.vault, self.out_path)
        with open(self.out_path, 'rb') as f:
            text = f.read().decode('utf-8')
        one, two = self.code('01000000001'), self.code('01000000002')
        self.assertEqual(text, 'customer_code,user_id\n%s,%s\n%s,%s\n%s,%s\n' % (one, self.U[0], one, self.U[1], two, self.U[2]))
        for secret in ('샵', '둘', '하나', '01000000001', '01000000002', '+82', '010-'):
            self.assertNotIn(secret, text)
        self.assertEqual((stats['members'], stats['no_phone'], stats['links'], stats['added_to_vault']), (4, 1, 3, 2))
        self.assertFalse(os.path.exists(self.members_path))
        self.assertEqual(sorted(os.listdir(self.dir.name)), ['links.csv', 'vault.bin'])
        saved = vault.Vault.open(self.vault_path, 'pw')
        self.assertEqual(saved.get(one)['name'], '샵 하나')
        self.assertEqual(saved.get(two)['name'], '샵 셋')

    def test_members_file_is_deleted_even_when_it_fails(self):
        self.write_members(self.U[0] + ',샵,01000000001\n')
        before = self.vault_bytes()
        with mock.patch.object(vault.Vault, 'save', side_effect=OSError('디스크 오류')):
            with self.assertRaises(OSError):
                link_members.run(self.members_path, self.vault, self.out_path)
        self.assertEqual(os.listdir(self.dir.name), ['vault.bin'])
        self.assertEqual(self.vault_bytes(), before)

    def test_bad_members_file_is_refused_and_deleted(self):
        for head, body in (
            ('user_id,phone,name\n', ''),
            ('\ufeffuser_id,name,phone\n', ''),
            ('', ''),
            (None, self.U[0] + ',샵\n'),
            (None, '샵,' + self.U[0] + ',01000000001\n'),
            (None, self.U[0] + ',샵,01000000001\n' + self.U[0] + ',샵,01000000002\n'),
        ):
            self.write_members(body, head=head)
            with self.assertRaises(ValueError, msg=repr((head, body))) as caught:
                link_members.run(self.members_path, self.vault, self.out_path)
            for secret in ('샵', '0100000000', self.U[0]):
                self.assertNotIn(secret, str(caught.exception))
            self.assertEqual(os.listdir(self.dir.name), ['vault.bin'])
        self.assertEqual(len(vault.Vault.open(self.vault_path, 'pw')), 0)

    def test_stale_members_file_is_refused_and_deleted(self):
        # 영구 삭제 전에 뽑아 둔 회원 파일로 돌리면 지운 회원이 되살아난다
        self.write_members(self.U[0] + ',샵,01000000001\n')
        mtime = os.path.getmtime(self.members_path)
        with self.assertRaises(link_members.StaleMembersFile):
            link_members.run(self.members_path, self.vault, self.out_path, now=mtime + 24 * 3600 + 1)
        self.assertEqual(os.listdir(self.dir.name), ['vault.bin'])
        self.write_members(self.U[0] + ',샵,01000000001\n')
        mtime = os.path.getmtime(self.members_path)
        self.assertEqual(link_members.run(self.members_path, self.vault, self.out_path, now=mtime + 24 * 3600)['links'], 1)

    def test_main_forgets_first_then_links_and_prints_only_counts(self):
        gone, back = self.code('01000000007'), self.code('01000000001')
        self.vault.put(gone, '지울 사람', '01000000007', '2020-03-01')
        self.vault.forget(back, '2026-12-01')
        self.vault.save()
        self.write_forget(gone + ',2021-12-20,five-years\n')
        self.write_members(self.U[0] + ',샵 하나,01000000001\n')
        printed = self.main()
        saved = vault.Vault.open(self.vault_path, 'pw')
        self.assertIsNone(saved.get(gone))
        self.assertEqual(saved.get(back)['name'], '샵 하나')
        self.assertEqual((len(saved), saved.forgotten_count()), (1, 1))  # 살아 있는 회원의 표시는 걷힌다
        with open(self.out_path, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'customer_code,user_id\n%s,%s\n' % (back, self.U[0]))
        self.assertFalse(os.path.exists(self.members_path))
        for secret in ('샵', '하나', '지울', '0100000000', gone, back, self.U[0]):
            self.assertNotIn(secret, printed)
        self.assertIn('짝 1', printed)

    def test_main_needs_an_existing_vault(self):
        self.write_forget()
        self.write_members(self.U[0] + ',샵,01000000001\n')
        os.unlink(self.vault_path)
        with self.assertRaises(SystemExit):
            self.main()
        self.assertEqual(os.listdir(self.dir.name), ['forget.csv'])

    def test_main_refuses_stale_members_file_without_touching_vault(self):
        self.vault.put(CODE, '가', '01000000009', '2020-03-01')
        self.vault.save()
        before = self.vault_bytes()
        self.write_forget(CODE + ',2021-12-20,five-years\n')
        self.write_members(self.U[0] + ',샵,01000000001\n')
        old = os.path.getmtime(self.members_path) - 24 * 3600 - 60
        os.utime(self.members_path, (old, old))
        with mock.patch.object(vault.Vault, 'open', side_effect=AssertionError('대응표를 열면 안 된다')):
            with self.assertRaises(SystemExit) as caught:
                self.main()
        self.assertIn('회원 파일', str(caught.exception))
        self.assertEqual(self.vault_bytes(), before)
        self.assertEqual(sorted(os.listdir(self.dir.name)), ['forget.csv', 'vault.bin'])

    def test_main_deletes_members_file_when_refused(self):
        self.write_members(self.U[0] + ',샵,01000000001\n')
        before = self.vault_bytes()
        refusals = (
            ({'LEDGER_PASSPHRASE': 'pw'}, 'customer_code,forget_on\n'),  # 지울 코드 파일의 머리글이 틀렸다
            ({'LEDGER_PASSPHRASE': 'px'}, 'customer_code,forget_on,reason\n'),  # 암호가 틀렸다
        )
        for env, forget_text in refusals:
            self.write_members(self.U[0] + ',샵,01000000001\n')
            with open(self.forget_path, 'w', encoding='utf-8', newline='') as f:
                f.write(forget_text)
            argv = ['link_members.py', '--members', self.members_path, '--vault', self.vault_path, '--forget', self.forget_path, '--out', self.out_path]
            with mock.patch('sys.argv', argv), mock.patch.dict(os.environ, env):
                with self.assertRaises(SystemExit):
                    link_members.main()
            self.assertEqual(sorted(os.listdir(self.dir.name)), ['forget.csv', 'vault.bin'])
            self.assertEqual(self.vault_bytes(), before)


class ExtractTest(unittest.TestCase):
    def test_extract_appends_and_counts_missing(self):
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
            src = io.StringIO('customer_code,total\nC-AAAAAAAAAAAA,100\nu:member-1,50\n')
            out = io.StringIO()
            missing = extract.attach(src, v, out)
        got = list(csv.DictReader(io.StringIO(out.getvalue())))
        self.assertEqual(missing, 1)
        self.assertEqual((got[0]['name'], got[0]['phone'], got[0]['total']), ('가게1', '01000000001', '100'))
        self.assertEqual((got[1]['name'], got[1]['phone']), ('', ''))

    def test_extract_accepts_the_header_of_the_screen_download(self):
        with tempfile.TemporaryDirectory() as d:
            v = vault.Vault.create(os.path.join(d, 'vault.bin'), 'pw')
            v.put('C-AAAAAAAAAAAA', '가게1', '01000000001', '2024-03-05')
            out = io.StringIO()
            missing = extract.attach(io.StringIO('고객 키,누적\r\nC-AAAAAAAAAAAA,100\r\n'), v, out)
        self.assertEqual(missing, 0)
        self.assertEqual(out.getvalue(), '고객 키,누적,name,phone\nC-AAAAAAAAAAAA,100,가게1,01000000001\n')

    def test_extract_refuses_a_list_without_a_code_column(self):
        with self.assertRaises(ValueError):
            extract.attach(io.StringIO('이름,누적\n가게1,100\n'), {}, io.StringIO())


if __name__ == '__main__':
    unittest.main()
