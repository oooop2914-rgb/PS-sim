-- Alternatif membuat admin pertama TANPA endpoint (jalankan sebagai OWNER di SQL Editor).
-- Akun harus sudah register lewat game lebih dulu.
UPDATE players SET role = 'admin' WHERE username = 'ryuga';
