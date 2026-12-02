CREATE TABLE `household_appearance` (
	`household_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'plain' NOT NULL,
	`image_id` text,
	`revision` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `household`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`image_id`) REFERENCES `household_appearance_image`(`image_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `household_appearance_image` (
	`image_id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`content_type` text NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`byte_size` integer NOT NULL,
	`data` blob NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `household`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `household_appearance_image_household_id_idx` ON `household_appearance_image` (`household_id`);