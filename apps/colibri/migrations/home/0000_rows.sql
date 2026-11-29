CREATE TABLE `rows` (
	`c` text NOT NULL,
	`k` text NOT NULL,
	`v` text,
	`u` integer NOT NULL,
	`s` integer NOT NULL,
	`by` text,
	PRIMARY KEY(`c`, `k`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rows_by_seq` ON `rows` (`s`);