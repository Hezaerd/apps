CREATE TABLE `households` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`owner_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `invites` (
	`household_id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`created_by` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_code_unique` ON `invites` (`code`);--> statement-breakpoint
ALTER TABLE `challenges` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `challenges` ADD `household_name` text;--> statement-breakpoint
ALTER TABLE `challenges` ADD `time_zone` text;--> statement-breakpoint
-- SQLite cannot add a NOT NULL column with a foreign key without rebuilding `users`, which
-- `credentials` and `sessions` reference. So the column is added nullable and filled here; the
-- Worker always sets it and treats a user without one as signed out.
ALTER TABLE `users` ADD `household_id` text REFERENCES households(id);--> statement-breakpoint
-- The household from before this migration keeps the Durable Object named `home`. Its first
-- member becomes its owner. A database without users gets no household.
INSERT INTO `households` (`id`, `name`, `owner_id`, `created_at`)
  SELECT 'home', 'La maison', `id`, `created_at` FROM `users` ORDER BY `created_at`, `id` LIMIT 1;--> statement-breakpoint
UPDATE `users` SET `household_id` = 'home';--> statement-breakpoint
CREATE INDEX `users_household_idx` ON `users` (`household_id`);