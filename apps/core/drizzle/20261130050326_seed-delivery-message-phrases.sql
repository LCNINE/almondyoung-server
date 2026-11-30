INSERT INTO "delivery_message_phrases" ("phrase", "created_at")
VALUES
	('빨리', now()),
	('제조일', now() + interval '1 millisecond'),
	('쇼핑백', now() + interval '2 milliseconds')
ON CONFLICT DO NOTHING;
