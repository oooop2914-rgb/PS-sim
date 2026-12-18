// Katalog game: SATU-SATUNYA sumber harga/gaji/slot untuk transaksi.
// Server memakai file ini; client menerimanya lewat login/me dan hanya menampilkannya.
// Tidak boleh berisi secret. File ini ikut ter-bundle ke browser.

export const PS_TYPES = ['jadul', 'reguler', 'mantap', 'sultan', 'vip'];
export const INV_TYPES = ['jadul', 'reguler', 'mantap', 'sultan']; // vip memakai stok 'sultan'

export const PS = {
  jadul:   { price: 120000,   rentPrice: 5000 },
  reguler: { price: 350000,   rentPrice: 10000 },
  mantap:  { price: 1500000,  rentPrice: 20000 },
  sultan:  { price: 15000000, rentPrice: 30000 },
  vip:     { price: 15000000, rentPrice: 50000 },
};

export const BUILDINGS = [
  { price: 0,        slots: { jadul: 4, reguler: 0,  mantap: 0,  sultan: 0, vip: 0 } },
  { price: 3000000,  slots: { jadul: 5, reguler: 3,  mantap: 0,  sultan: 0, vip: 0 } },
  { price: 3000000,  slots: { jadul: 3, reguler: 5,  mantap: 2,  sultan: 0, vip: 0 } },
  { price: 10000000, slots: { jadul: 0, reguler: 10, mantap: 5,  sultan: 2, vip: 0 } },
  { price: 80000000, slots: { jadul: 0, reguler: 20, mantap: 15, sultan: 0, vip: 10 } },
];

export const UNLOCKS = {
  fb:  { price: 200000,  column: 'fb_unlocked' },
  fan: { price: 120000,  column: 'fan_unlocked' },
  ac:  { price: 7000000, column: 'ac_unlocked' },
};

export const EMPLOYEES = {
  operator:    { id: 1, name: 'Satria', role: 'operator',    salary: 50000,  desc: 'Auto Usir Anak Bolos' },
  cook:        { id: 2, name: 'Chelsea', role: 'cook',       salary: 70000,  desc: 'Auto Layani F&B' },
  teknisi:     { id: 3, name: 'Jono', role: 'teknisi',       salary: 60000,  desc: 'Auto Perbaiki Stik Rusak' },
  marketing:   { id: 4, name: 'Dita', role: 'marketing',     salary: 80000,  desc: 'Banyak Pelanggan' },
  kasir:       { id: 5, name: 'Adel', role: 'kasir',         salary: 45000,  desc: 'Bonus Income Rental +10%' },
  vip_manager: { id: 6, name: 'Kalag', role: 'vip_manager',  salary: 150000, desc: 'Auto Usir Perokok VIP' },
  janitor:     { id: 7, name: 'Kemal', role: 'janitor',      salary: 10000,  desc: 'Bersih-bersih (+Reputasi)' },
};

export const FB_MAX_PRICE = 25000;
export const ROLE_DISCOUNT = { manajer: 20, direktur: 35, ceo: 60 };
export const ROLE_DAILY_BONUS = { manajer: 150000, direktur: 300000, ceo: 550000 };
export const SELL_RATIO = 0.7;
export const PINJOL_MAX = 50000000;
export const ACHIEVEMENTS = { m5: 5000000, m10: 10000000, m100: 100000000 };

// Gacha: [batas_bawah_roll_eksklusif_atas, pengali]. Dihitung di SERVER.
export const GACHA_TABLE = [
  [0.60, 0],
  [0.90, 1.5],
  [0.99, 2],
  [1.0001, 10],
];

export function publicCatalog() {
  return { ps: PS, buildings: BUILDINGS, unlocks: UNLOCKS, employees: EMPLOYEES, roleDiscount: ROLE_DISCOUNT, sellRatio: SELL_RATIO, pinjolMax: PINJOL_MAX };
}
