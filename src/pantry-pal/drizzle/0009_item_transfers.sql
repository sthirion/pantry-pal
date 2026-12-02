CREATE TABLE `item_transfer_receipt` (
	`household_id` text NOT NULL,
	`transfer_id` text NOT NULL,
	`action` text NOT NULL,
	`source_list_id` text NOT NULL,
	`source_item_id` text NOT NULL,
	`destination_list_id` text NOT NULL,
	`destination_item_id` text NOT NULL,
	`destination_outcome` text NOT NULL,
	`source_snapshot` text NOT NULL,
	`destination_snapshot` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`household_id`, `transfer_id`)
);
--> statement-breakpoint
CREATE INDEX `item_transfer_receipt_destination_item_id_idx` ON `item_transfer_receipt` (`destination_item_id`);