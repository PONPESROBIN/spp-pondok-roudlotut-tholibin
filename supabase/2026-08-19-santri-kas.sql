-- MIGRASI FITUR DATA SANTRI & AUDIT TRANSAKSI
-- Jalankan di Supabase SQL Editor pada project yang sudah dipakai aplikasi.
-- Tidak menonaktifkan RLS dan tidak mengubah tabel profiles.

alter table public.students
  add column if not exists gender text default '',
  add column if not exists wali_name text default '',
  add column if not exists wali_phone text default '',
  add column if not exists address text default '';

update public.students
set status = 'Aktif'
where status is null or btrim(status) = '';

-- Status santri menggunakan text agar kompatibel dengan data lama.
-- Nilai yang dipakai aplikasi: Aktif, Pulang, Keluar, Lulus, Nonaktif.

-- Pastikan role aplikasi tetap dapat membaca/mengubah data melalui RLS
-- sesuai policy yang SUDAH ada. Jangan disable RLS.

-- Izinkan status baru tanpa menghapus data lama.
-- Aman untuk kolom text/varchar. Jika sebelumnya enum, ubah menjadi text.
do $$
declare
  col_type text;
begin
  select data_type into col_type
  from information_schema.columns
  where table_schema='public' and table_name='students' and column_name='status';

  if col_type in ('USER-DEFINED','character varying','character') then
    execute 'alter table public.students alter column status type text using status::text';
  end if;
end $$;
