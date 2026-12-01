DELETE FROM `anchors` WHERE `record_id` NOT IN (SELECT `id` FROM `records`);
--> statement-breakpoint
DELETE FROM `links` WHERE `record_id` NOT IN (SELECT `id` FROM `records`);
--> statement-breakpoint
DELETE FROM `record_embeddings` WHERE `record_id` NOT IN (SELECT `id` FROM `records`);
--> statement-breakpoint
DELETE FROM `outbox` WHERE `record_id` NOT IN (SELECT `id` FROM `records`);
