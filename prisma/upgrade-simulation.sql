-- Mode démonstration (bac à sable avec horloge propre).
-- À exécuter UNE SEULE FOIS sur la base de production (hPanel > Bases de données > phpMyAdmin > SQL),
-- AVANT de déployer la version du code qui contient le mode démonstration.
-- Uniquement additif : une table, deux colonnes optionnelles (NULL = donnée réelle), des index et des clés étrangères.
-- Aucune donnée existante n'est modifiée ; l'ancienne version du code continue de fonctionner après ce script.
-- Sans effet sur schema.sql, qui contient déjà ces objets pour une installation neuve.

CREATE TABLE `simulation` (
    `id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `ownerId` VARCHAR(36) NOT NULL,
    `simulatedNow` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `simulation_ownerId_idx`(`ownerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `user`
    ADD COLUMN `simulationId` VARCHAR(36) NULL AFTER `pinLockedUntil`,
    ADD INDEX `user_simulationId_idx`(`simulationId`);

ALTER TABLE `tontine`
    ADD COLUMN `simulationId` VARCHAR(36) NULL AFTER `createdById`,
    ADD INDEX `tontine_simulationId_idx`(`simulationId`);

ALTER TABLE `user` ADD CONSTRAINT `user_simulationId_fkey` FOREIGN KEY (`simulationId`) REFERENCES `simulation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `tontine` ADD CONSTRAINT `tontine_simulationId_fkey` FOREIGN KEY (`simulationId`) REFERENCES `simulation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `simulation` ADD CONSTRAINT `simulation_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `user`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
