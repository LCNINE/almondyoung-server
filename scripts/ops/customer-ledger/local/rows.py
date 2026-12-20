"""받은 주문 파일의 한 줄에서 실을 줄을 고른다. 열 이름은 받은 파일 그대로다."""
import re

import phone as _phone

PRODUCT = '상품명(상품미매칭시 판매처상품명)'
NAME_MIN = 2  # 이보다 짧은 이름은 글 속에서 찾지 않는다(한 글자는 어디에나 있다)
PERSON_FIELDS = (('주문자', '주문자휴대폰'), ('주문자', '주문자전화번호'), ('수령자', '수령자휴대폰'))


def _int(text: str, fallback: int) -> int:
    try:
        return int(str(text).replace(',', '').strip())
    except ValueError:
        return fallback


def _person(row: dict):
    for name_field, phone_field in PERSON_FIELDS:
        name = (row.get(name_field) or '').replace(' ', '')
        if not name or '*' in name or '파기' in name:
            continue
        number = _phone.normalize(row.get(phone_field) or '')
        if number:
            return name, number, 'orderer' if name_field == '주문자' else 'receiver'
    return None


def _carries_pii(row: dict, texts) -> bool:
    """서버로 올라갈 글 칸(상품 이름·주문 번호)에 그 줄 사람의 이름이나 번호가 섞여 있는가."""
    numbers = {_phone.normalize(row.get(field) or '') for _, field in PERSON_FIELDS} - {''}
    names = {(row.get(field) or '').replace(' ', '') for field in ('주문자', '수령자')}
    names = {name for name in names if len(name) >= NAME_MIN and '*' not in name and '파기' not in name}
    for text in texts:
        digits = re.sub(r'\D', '', text)
        squeezed = text.replace(' ', '')
        if any(number in digits for number in numbers) or any(name in squeezed for name in names):
            return True
    return False


def classify(row: dict, sellers: dict):
    """(실을 줄, 'ok') 또는 (None, 빠진 사유). 사유: seller · unshippable · no-person · pii-in-text"""
    channel = sellers.get(row.get('판매처명') or '')
    if channel is None:
        return None, 'seller'
    if row.get('출고여부') == '출고불가능':
        return None, 'unshippable'
    person = _person(row)
    if person is None:
        return None, 'no-person'
    product_name = row.get(PRODUCT) or row.get('판매처상품명') or ''
    order_no = row['판매처주문번호']
    if _carries_pii(row, (product_name, order_no)):
        return None, 'pii-in-text'
    return {
        'source_line_no': row['일련번호'],
        'name': person[0],
        'phone': person[1],
        'via': person[2],
        'order_no': order_no,
        'channel': channel,
        'ordered_on': row['주문일자'][:10],
        'product_name': product_name,
        'qty': _int(row.get('주문수량', ''), 1),
        'amount': _int(row.get('주문금액', ''), 0),
    }, 'ok'


def select(row: dict, sellers: dict):
    return classify(row, sellers)[0]
