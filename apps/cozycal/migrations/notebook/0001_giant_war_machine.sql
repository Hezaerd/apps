CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`cursor` integer
);
--> statement-breakpoint
ALTER TABLE `rows` ADD `by` text;