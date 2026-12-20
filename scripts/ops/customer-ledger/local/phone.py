"""전화번호를 한 모양으로. 실제 번호가 아니면 빈 문자열."""
import re


def normalize(raw: str) -> str:
    if not raw or '*' in raw:
        return ''
    digits = re.sub(r'\D', '', raw)
    if digits.startswith('82'):
        rest = digits[2:]
        digits = rest if rest.startswith('0') else '0' + rest
    if len(digits) == 10 and digits.startswith('10'):  # 숫자 셀로 저장돼 앞자리 0 이 사라진 휴대폰 번호
        digits = '0' + digits
    if len(digits) < 9 or len(digits) > 11 or not digits.startswith('0'):  # 11자리를 넘으면 한 칸에 번호가 둘
        return ''
    if len(set(digits[3:])) <= 1:  # 0100000000 처럼 채워 넣은 값
        return ''
    if digits.startswith('050'):  # 안심번호 — 주문마다 달라 사람을 묶을 수 없다
        return ''
    return digits
