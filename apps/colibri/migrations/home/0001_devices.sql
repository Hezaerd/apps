CREATE TABLE `devices` (
	`endpoint` text PRIMARY KEY NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `facts` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text NOT NULL
);
