CREATE TABLE `grocery_edits` (
	`author` text NOT NULL,
	`grocery_id` text NOT NULL,
	`before` text,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL,
	PRIMARY KEY(`author`, `grocery_id`)
);
--> statement-breakpoint
CREATE INDEX `grocery_edits_by_item` ON `grocery_edits` (`grocery_id`);