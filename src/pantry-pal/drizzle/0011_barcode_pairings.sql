CREATE TABLE `barcode_pairing` (
	`household_id` text NOT NULL,
	`barcode` text NOT NULL,
	`name` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`household_id`, `barcode`)
);
--> statement-breakpoint
CREATE INDEX `barcode_pairing_household_version_idx` ON `barcode_pairing` (`household_id`,`version`);