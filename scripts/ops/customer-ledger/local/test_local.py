"""로컬 도구 테스트. 값은 전부 지어낸 것이다. 실행: python3 -m unittest -v"""
import csv
import io
import os
import tempfile
import unittest
from unittest import mock

import customer_code
import extract
import phone
import prepare
import rows
import vault

SELLERS = {'acme-market 스토어': 'market', 'acme 옛몰': 'legacy-mall'}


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
                    prepare.run([raw()], SELLERS, v, out_path)
            self.assertEqual(os.listdir(d), ['vault.bin'])
            prepare.run([raw()], SELLERS, v, out_path)
            self.assertTrue(os.path.exists(out_path))
            with open(out_path, encoding='utf-8') as f:
                code = next(csv.DictReader(f))['customer_code']
            self.assertIsNotNone(vault.Vault.open(os.path.join(d, 'vault.bin'), 'pw').get(code))

    def test_new_passphrase_must_be_typed_twice(self):
        answers = iter(['pw', 'pw'])
        self.assertEqual(prepare.new_passphrase(lambda prompt: next(answers)), 'pw')
        answers = iter(['pw', 'px'])
        with self.assertRaises(SystemExit):
            prepare.new_passphrase(lambda prompt: next(answers))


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


if __name__ == '__main__':
    unittest.main()
