-- Databases created before Drizzle already hold these tables, so the baseline must be a no-op on them.
CREATE TABLE IF NOT EXISTS `devices` (
	`endpoint` text PRIMARY KEY NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `facts` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `rows` (
	`c` text NOT NULL,
	`k` text NOT NULL,
	`v` text,
	`u` integer NOT NULL,
	`s` integer NOT NULL,
	PRIMARY KEY(`c`, `k`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `rows_by_seq` ON `rows` (`s`);