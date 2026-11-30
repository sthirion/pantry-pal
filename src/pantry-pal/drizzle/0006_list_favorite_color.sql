CREATE TABLE `list_change` (
	`list_id` text NOT NULL,
	`household_id` text NOT NULL,
	`list_revision` integer NOT NULL,
	`mutation_id` text NOT NULL,
	`fields` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`list_id`, `list_revision`),
	FOREIGN KEY (`list_id`) REFERENCES `shopping_list`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `list_change_created_at_idx` ON `list_change` (`created_at`);--> statement-breakpoint
CREATE TABLE `list_mutation_receipt` (
	`household_id` text NOT NULL,
	`mutation_id` text NOT NULL,
	`list_id` text NOT NULL,
	`base_list_revision` integer NOT NULL,
	`changes` text NOT NULL,
	`applied_fields` text NOT NULL,
	`conflicts` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`household_id`, `mutation_id`),
	FOREIGN KEY (`list_id`) REFERENCES `shopping_list`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `list_mutation_receipt_list_id_idx` ON `list_mutation_receipt` (`list_id`);--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `favorite` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `color` text;--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `list_revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `pruned_through_list_revision` integer DEFAULT 0 NOT NULL;
