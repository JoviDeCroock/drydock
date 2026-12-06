CREATE TABLE `npm_package_exclusions` (
	`organization_id` text NOT NULL,
	`registry_url` text NOT NULL,
	`package_name` text NOT NULL,
	`excluded_at` integer NOT NULL,
	`excluded_by` text,
	PRIMARY KEY(`organization_id`, `registry_url`, `package_name`),
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`excluded_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `npm_package_exclusions_package_idx` ON `npm_package_exclusions` (`registry_url`,`package_name`);--> statement-breakpoint
-- Shared-organization claims used to need no confirmation. Management now
-- requires one everywhere, so every existing shared claim keeps its standing.
UPDATE `npm_package_claims` SET `management_confirmed_at` = `claimed_at`
WHERE `management_confirmed_at` IS NULL AND `organization_id` IN (
  SELECT `id` FROM `organizations` WHERE `id` != 'personal:' || `owner_user_id`
);
