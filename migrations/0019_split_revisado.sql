-- El día del último split que la persona ha revisado en ese instrumento: solo avisa uno
-- posterior. NULL en los que ya hay, que no han revisado ninguno.
ALTER TABLE `user_instruments` ADD COLUMN `reviewed_split` text;
