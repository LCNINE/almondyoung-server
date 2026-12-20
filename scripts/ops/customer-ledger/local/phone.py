"""전화번호를 한 모양으로. 실제 번호가 아니면 빈 문자열."""
import re


def normalize(raw: str) -> str:
    if not raw or '*' in raw:
        return ''
    digits = re.sub(r'\D', '', raw)
    if digits.startswith('82'):
        digits = '0' + digits[2:]
    if len(digits) < 9 or not digits.startswith('0'):
        return ''
    if len(set(digits[3:])) <= 1:  # 0100000000 처럼 채워 넣은 값
        return ''
    if digits.startswith('050'):  # 안심번호 — 주문마다 달라 사람을 묶을 수 없다
        return ''
    return digits
