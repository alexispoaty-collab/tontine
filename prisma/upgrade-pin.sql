-- Passage de la connexion par code SMS à la connexion par PIN.
-- À exécuter UNE SEULE FOIS sur la base de production (hPanel > Bases de données > phpMyAdmin > SQL),
-- sur une base qui contient déjà le schéma précédent. Ne touche à aucune donnée existante.
-- Sans effet sur schema.sql, qui contient déjà ces objets pour une installation neuve.

ALTER TABLE `user`
    ADD COLUMN `pinSetAt` DATETIME(3) NULL,
    ADD COLUMN `pinFailedCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `pinLockedUntil` DATETIME(3) NULL;

CREATE TABLE `access_code` (
    `id` VARCHAR(36) NOT NULL,
    `userId` VARCHAR(36) NOT NULL,
    `codeHash` VARCHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `issuedById` VARCHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `access_code_userId_usedAt_idx`(`userId`, `usedAt`),
    INDEX `access_code_issuedById_idx`(`issuedById`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `access_code` ADD CONSTRAINT `access_code_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `access_code` ADD CONSTRAINT `access_code_issuedById_fkey` FOREIGN KEY (`issuedById`) REFERENCES `user`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
