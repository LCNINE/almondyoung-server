"""받은 주문 파일의 한 줄에서 실을 줄을 고른다. 열 이름은 받은 파일 그대로다."""
import phone as _phone

PRODUCT = '상품명(상품미매칭시 판매처상품명)'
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
            return name, number
    return None


def select(row: dict, sellers: dict):
    channel = sellers.get(row.get('판매처명') or '')
    if channel is None or row.get('출고여부') == '출고불가능':
        return None
    person = _person(row)
    if person is None:
        return None
    return {
        'source_line_no': row['일련번호'],
        'name': person[0],
        'phone': person[1],
        'order_no': row['판매처주문번호'],
        'channel': channel,
        'ordered_on': row['주문일자'][:10],
        'product_name': row.get(PRODUCT) or row.get('판매처상품명') or '',
        'qty': _int(row.get('주문수량', ''), 1),
        'amount': _int(row.get('주문금액', ''), 0),
    }
