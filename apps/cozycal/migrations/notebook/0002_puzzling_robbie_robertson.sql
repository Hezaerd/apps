CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`agent` text NOT NULL,
	`at` integer NOT NULL,
	`body` text NOT NULL
);
