ALTER TABLE `shopping_list` ADD `position` text;--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `position_moved_at` integer;--> statement-breakpoint
ALTER TABLE `shopping_list` ADD `position_move_revision` text;--> statement-breakpoint
ALTER TABLE `list_item` ADD `position` text;--> statement-breakpoint
ALTER TABLE `list_item` ADD `position_moved_at` integer;--> statement-breakpoint
ALTER TABLE `list_item` ADD `position_move_revision` text;--> statement-breakpoint
UPDATE `shopping_list` SET `position` = (
	SELECT printf('%06d', `ranked`.`rank`) || 'V'
	FROM (
		SELECT `id`, row_number() OVER (PARTITION BY `household_id`, `favorite` ORDER BY `name_key`, `id`) AS `rank`
		FROM `shopping_list`
		WHERE `deleted_at` IS NULL
	) AS `ranked`
	WHERE `ranked`.`id` = `shopping_list`.`id`
)
WHERE `deleted_at` IS NULL;--> statement-breakpoint
UPDATE `list_item` SET `position` = (
	SELECT printf('%06d', `ranked`.`rank`) || 'V'
	FROM (
		SELECT `id`, row_number() OVER (PARTITION BY `list_id`, `favorite` ORDER BY `id`) AS `rank`
		FROM `list_item`
		WHERE `deleted_at` IS NULL
	) AS `ranked`
	WHERE `ranked`.`id` = `list_item`.`id`
)
WHERE `deleted_at` IS NULL;
