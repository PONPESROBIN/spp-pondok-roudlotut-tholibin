import { FormEvent, ReactNode, useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";

type Role = "superadmin" | "bendahara" | "pengurus";
type Page =
  | "dashboard"
  | "sekolah"
  | "siswa"
  | "input"
  | "transaksi"
  | "konfirmasi"
  | "penerimaan"
  | "pelunasan"
  | "tunggakan"
  | "laporan"
  | "laporan-lain"
  | "backup"
  | "pengguna";

// A row from the "profiles" table (name + role for a login account).
type Profile = { id: string; name: string; role: Role; email?: string };
// The currently logged-in account, combining Supabase Auth (email) with
// the matching profiles row (name + role).
type Session = Profile & { email: string };
type StudentStatus = "Aktif" | "Pulang" | "Keluar" | "Lulus" | "Nonaktif";
type Student = {
  id: string;
  nis: string;
  name: string;
  gender: "Laki-laki" | "Perempuan" | "";
  className: string;
  room: string;
  waliName: string;
  waliPhone: string;
  address: string;
  status: StudentStatus;
};
type PaymentType = { id: string; name: string; amount: number; active: boolean };
type Transaction = {
  id: string;
  date: string;
  studentId: string;
  typeId: string;
  month: string;
  amount: number;
  method: string;
  direction: "in" | "out";
  note: string;
  status: "Lunas" | "Menunggu" | "Dibatalkan";
};

type Settings = {
  schoolName: string;
  shortName: string;
  address: string;
  phone: string;
  tagline: string;
  logoText: string;
  logoUrl: string;
  dueDay: number;
};

// Single source of truth for which roles may open which page. Used both to
// hide sidebar links AND to guard navigation itself, so a page restricted to
// (say) superadmin can never be reached by clicking a button on a page a
// lower-privilege role IS allowed to see (e.g. a "quick action" button).
const pageRoles: Partial<Record<Page, Role[]>> = {
  sekolah: ["superadmin"],
  input: ["superadmin", "bendahara"],
  konfirmasi: ["superadmin", "bendahara"],
  "laporan-lain": ["superadmin", "bendahara"],
  backup: ["superadmin"],
  pengguna: ["superadmin"],
};

function canAccessPage(page: Page, role: Role): boolean {
  const allowed = pageRoles[page];
  return !allowed || allowed.includes(role);
}

const now = new Date();
const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

const defaultStudents: Student[] = [];

const defaultTypes: PaymentType[] = [
  { id: "spp", name: "SPP", amount: 0, active: true },
];

const defaultSettings: Settings = {
  schoolName: "PONDOK PESANTREN",
  shortName: "PONDOK PESANTREN",
  address: "Alamat pesantren belum diatur",
  phone: "",
  tagline: "Sistem Administrasi Pembayaran Pondok",
  logoText: "PP",
  logoUrl: "",
  dueDay: 10,
};

const defaultTransactions: Transaction[] = [];

// ---- Terjemahan antara bentuk data di aplikasi (camelCase) dan
// bentuk kolom di tabel Supabase (snake_case). ----
const toDbStudent = (s: Student) => ({
  id: s.id, nis: s.nis, name: s.name, gender: s.gender, class_name: s.className,
  room: s.room, wali_name: s.waliName, wali_phone: s.waliPhone, address: s.address,
  status: s.status
});
const fromDbStudent = (r: any): Student => ({
  id: r.id, nis: r.nis ?? "", name: r.name ?? "", gender: r.gender ?? "",
  className: r.class_name ?? "", room: r.room ?? "", waliName: r.wali_name ?? "",
  waliPhone: r.wali_phone ?? "", address: r.address ?? "", status: (r.status ?? "Aktif") as StudentStatus
});
const toDbType = (t: PaymentType) => ({ id: t.id, name: t.name, amount: t.amount, active: t.active });
const fromDbType = (r: any): PaymentType => ({ id: r.id, name: r.name, amount: r.amount, active: r.active });
const toDbTransaction = (t: Transaction) => ({ id: t.id, date: t.date, student_id: t.studentId, type_id: t.typeId, month: t.month, amount: t.amount, method: t.method, direction: t.direction, note: t.note, status: t.status });
const fromDbTransaction = (r: any): Transaction => ({ id: r.id, date: r.date, studentId: r.student_id, typeId: r.type_id, month: r.month, amount: r.amount, method: r.method, direction: r.direction, note: r.note, status: r.status });
const toDbSettings = (s: Settings) => ({ id: 1, school_name: s.schoolName, short_name: s.shortName, address: s.address, phone: s.phone, tagline: s.tagline, logo_text: s.logoText, logo_url: s.logoUrl, due_day: s.dueDay });
const fromDbSettings = (r: any): Settings => ({ schoolName: r.school_name, shortName: r.short_name, address: r.address, phone: r.phone, tagline: r.tagline, logoText: r.logo_text, logoUrl: r.logo_url, dueDay: r.due_day });

// Bandingkan data lama vs baru, lalu kirim hanya bagian yang berubah ke
// Supabase (hapus baris yang hilang, simpan baris yang baru/berubah).
// Dengan ini, semua tempat di aplikasi yang sudah terbiasa memanggil
// setStudents/setTypes/setTransactions tidak perlu diubah sama sekali —
// penyimpanan ke cloud terjadi otomatis di belakang layar.
async function syncTable<T extends { id: string }>(table: string, prev: T[], next: T[], toRow: (item: T) => any) {
  const nextIds = new Set(next.map((x) => x.id));
  const removed = prev.filter((x) => !nextIds.has(x.id)).map((x) => x.id);
  const changed = next.filter((x) => {
    const before = prev.find((p) => p.id === x.id);
    return !before || JSON.stringify(before) !== JSON.stringify(x);
  });
  try {
    if (removed.length) await supabase.from(table).delete().in("id", removed);
    if (changed.length) await supabase.from(table).upsert(changed.map(toRow));
  } catch (e) {
    console.error(`Gagal menyimpan ke tabel ${table}`, e);
  }
}

function makeSyncedSetter<T extends { id: string }>(
  table: string,
  setState: (updater: T[] | ((prev: T[]) => T[])) => void,
  toRow: (item: T) => any
) {
  return (updater: T[] | ((prev: T[]) => T[])) => {
    setState((prev: T[]) => {
      const next = typeof updater === "function" ? (updater as (p: T[]) => T[])(prev) : updater;
      syncTable(table, prev, next, toRow);
      return next;
    });
  };
}

function money(value: number) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
}

function dateId() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

function monthLabel(value: string) {
  if (!value) return "-";
  const [y, m] = value.split("-");
  const names = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  return `${names[Number(m) - 1]} ${y}`;
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    home: "M3 10.5 12 3l9 7.5M5.5 9v10h13V9M9 19v-6h6v6",
    school: "M3 21h18M5 21V9l7-4 7 4v12M8 12h2M14 12h2M8 16h2M14 16h2",
    users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
    wallet: "M3 7h18v13H3zM3 7V5a2 2 0 0 1 2-2h13M16 14h5",
    list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
    check: "M20 6 9 17l-5-5",
    chart: "M4 19V5M4 19h17M8 16v-5M12 16V8M16 16v-3M20 16V6",
    alert: "M12 3 2 21h20L12 3ZM12 9v4M12 17h.01",
    file: "M6 2h9l5 5v15H6zM15 2v6h6M9 13h6M9 17h6",
    settings: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 1.7-.06-.06A1.7 1.7 0 0 0 16.2 18a1.7 1.7 0 0 0-1.04 1.56V20h-2.4v-.44A1.7 1.7 0 0 0 11.72 18a1.7 1.7 0 0 0-1.88.34l-.06.06-1.7-1.7.06-.06A1.7 1.7 0 0 0 8.48 15a1.7 1.7 0 0 0-1.56-1.04H6v-2.4h.92A1.7 1.7 0 0 0 8.48 10a1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.7-1.7.06.06A1.7 1.7 0 0 0 11.72 6a1.7 1.7 0 0 0 1.04-1.56V4h2.4v.44A1.7 1.7 0 0 0 16.2 6a1.7 1.7 0 0 0 1.88-.34l.06-.06 1.7 1.7-.06.06A1.7 1.7 0 0 0 19.4 10a1.7 1.7 0 0 0 1.56 1.04H22v2.4h-.92A1.7 1.7 0 0 0 19.4 15Z",
    logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
    search: "M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15",
    print: "M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z",
    plus: "M12 5v14M5 12h14",
    download: "M12 3v12M7 10l5 5 5-5M5 21h14",
    upload: "M12 21V9M7 14l5-5 5 5M5 3h14",
    eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    lock: "M6 10V7a6 6 0 0 1 12 0v3M5 10h14v11H5z",
    edit: "M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z",
    trash: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6h16Z",
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] || paths.file} /></svg>;
}

function LogoMark({ settings, className = "" }: { settings: Settings; className?: string }) {
  return settings.logoUrl ? <img className={`logo-image ${className}`} src={settings.logoUrl} alt={settings.shortName} /> : <div className={`logo-fallback ${className}`}>{settings.logoText}</div>;
}

function printThermalReceipt({ settings, student, type, amount, month, method, transactionId, date, paper = "80mm" }: any) {
  const popup = window.open("", "_blank", "width=420,height=760");
  if (!popup) { alert("Popup diblokir browser. Izinkan popup untuk mencetak struk."); return; }
  const width = paper === "58mm" ? "48mm" : "72mm";
  const safe = (v: string) => String(v ?? "-").replace(/[&<>\"']/g, (c: string) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c] || c));
  const logo = settings.logoUrl ? `<img src="${settings.logoUrl}" style="width:42px;height:42px;object-fit:contain;border-radius:50%;margin-bottom:5px" />` : `<div style="width:42px;height:42px;border-radius:50%;background:#e9f6f2;color:#168b78;display:flex;align-items:center;justify-content:center;font-weight:800;margin:0 auto 5px">${safe(settings.logoText)}</div>`;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Struk ${safe(transactionId)}</title><style>@page{size:${paper} auto;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}body{width:${width};margin:0 auto;font-family:Arial,Helvetica,sans-serif;color:#111;font-size:11px;line-height:1.35}.receipt{width:100%;padding:7px 3px}.head{text-align:center}.head .name{font-size:13px;font-weight:800;line-height:1.2}.head .sub{font-size:8px;color:#555;margin-top:2px}.line{border-top:1px dashed #333;margin:7px 0}.row{display:flex;justify-content:space-between;gap:8px;margin:4px 0}.row span{color:#555}.row b{text-align:right;max-width:65%;overflow-wrap:anywhere}.total{border-top:1px solid #111;margin-top:7px;padding-top:7px;display:flex;justify-content:space-between;font-size:14px;font-weight:800}.thanks{text-align:center;font-size:8px;margin-top:10px}.meta{text-align:center;font-size:7px;color:#666;margin-top:7px}@media print{body{width:${width}}}</style></head><body><div class="receipt"><div class="head">${logo}<div class="name">${safe(settings.schoolName)}</div><div class="sub">${safe(settings.address)}</div><div class="sub">${safe(settings.phone)}</div><div class="sub">BUKTI PEMBAYARAN</div></div><div class="line"></div><div class="row"><span>No. Transaksi</span><b>${safe(transactionId)}</b></div><div class="row"><span>Tanggal</span><b>${safe(date)}</b></div><div class="row"><span>Santri</span><b>${safe(student?.name || "-")}</b></div><div class="row"><span>NIS</span><b>${safe(student?.nis || "-")}</b></div><div class="row"><span>Pembayaran</span><b>${safe(type?.name || "-")}</b></div><div class="row"><span>Periode</span><b>${safe(monthLabel(month))}</b></div><div class="row"><span>Metode</span><b>${safe(method)}</b></div><div class="total"><span>TOTAL</span><span>${safe(money(Number(amount)))}</span></div><div class="thanks">Terima kasih atas pembayaran Anda.<br>Semoga menjadi amal yang bermanfaat.</div><div class="meta">${safe(settings.shortName)}</div></div><script>window.onload=()=>{setTimeout(()=>window.print(),150)};<\/script></body></html>`);
  popup.document.close();
}

function Login({ settings }: { settings: Settings }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (error) setError("Email atau password salah.");
  }

  return (
    <div className="login-shell">
      <div className="batik-corner batik-left" />
      <div className="batik-corner batik-right" />
      <div className="login-card">
        <div className="login-logo"><LogoMark settings={settings} /></div>
        <div className="login-title">{settings.shortName}</div>
        <div className="login-subtitle">{settings.schoolName}</div>
        <div className="login-arabic">بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ</div>
        <form onSubmit={submit}>
          <label>Email</label>
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Masukkan email akun" autoComplete="username" />
          <label>Password</label>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Masukkan password" autoComplete="current-password" />
          {error && <div className="error-box">{error}</div>}
          <button className="btn primary full" type="submit" disabled={loading}>{loading ? "Memeriksa..." : "Masuk ke Sistem"}</button>
        </form>
        <div className="login-help">Gunakan akun sesuai hak akses. Admin Super mengatur patokan pembayaran dan identitas pesantren.</div>
      </div>
    </div>
  );
}

function App() {
  // Akun yang sedang login (dari Supabase Auth) + profil (nama & peran).
  const [authUser, setAuthUser] = useState<{ id: string; email?: string } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState("");
  const [profiles, setProfiles] = useState<Profile[]>([]);

  // Data operasional — sekarang sumber kebenarannya ada di Supabase,
  // state ini cuma "salinan kerja" di layar.
  const [students, setStudentsRaw] = useState<Student[]>(defaultStudents);
  const [types, setTypesRaw] = useState<PaymentType[]>(defaultTypes);
  const [transactions, setTransactionsRaw] = useState<Transaction[]>(defaultTransactions);
  const [settings, setSettingsRaw] = useState<Settings>(defaultSettings);

  const [page, setPage] = useState<Page>("dashboard");
  const [notice, setNotice] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  // Pantau status login Supabase Auth.
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setAuthUser(data.session?.user ?? null);
      setAuthLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, sessionData) => {
      setAuthUser(sessionData?.user ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // Setelah login, ambil profil (nama & peran) akun ini.
  useEffect(() => {
    if (!authUser) { setProfile(null); return; }
    setProfileError("");
    supabase.from("profiles").select("id,name,role,email").eq("id", authUser.id).single()
      .then(({ data, error }) => {
        if (error) { setProfileError(error.message); return; }
        if (data) setProfile(data as Profile);
        else setProfileError("Akun ini belum punya data profil (nama & hak akses) di database.");
      });
  }, [authUser]);

  // Setelah profil siap, ambil seluruh data operasional dari Supabase.
  useEffect(() => {
    if (!profile) return;
    (async () => {
      const [s, t, tx, st, pr] = await Promise.all([
        supabase.from("students").select("*"),
        supabase.from("payment_types").select("*"),
        supabase.from("transactions").select("*"),
        supabase.from("settings").select("*").eq("id", 1).maybeSingle(),
        supabase.from("profiles").select("id,name,role,email"),
      ]);
      if (s.data) setStudentsRaw(s.data.map(fromDbStudent));
      if (t.data) setTypesRaw(t.data.map(fromDbType));
      if (tx.data) setTransactionsRaw(tx.data.map(fromDbTransaction));
      if (st.data) setSettingsRaw(fromDbSettings(st.data));
      if (pr.data) setProfiles(pr.data as Profile[]);
    })();
  }, [profile]);

  // "Setter" yang otomatis mengirim perubahan ke Supabase di belakang
  // layar — semua komponen anak tetap memanggil setStudents/setTypes/
  // setTransactions persis seperti sebelumnya, tidak ada yang berubah.
  const setStudents = useMemo(() => makeSyncedSetter<Student>("students", setStudentsRaw, toDbStudent), []);
  const setTypes = useMemo(() => makeSyncedSetter<PaymentType>("payment_types", setTypesRaw, toDbType), []);
  const setTransactions = useMemo(() => makeSyncedSetter<Transaction>("transactions", setTransactionsRaw, toDbTransaction), []);
  const setSettings = (updater: Settings | ((prev: Settings) => Settings)) => {
    setSettingsRaw((prev) => {
      const next = typeof updater === "function" ? (updater as (p: Settings) => Settings)(prev) : updater;
      supabase.from("settings").update(toDbSettings(next)).eq("id", 1).then(({ error }) => { if (error) console.error(error); });
      return next;
    });
  };

  if (authLoading) {
    return <div className="login-shell"><div className="login-card"><p className="muted">Memuat...</p></div></div>;
  }

  if (!authUser) {
    return <Login settings={settings} />;
  }

  if (!profile) {
    return (
      <div className="login-shell">
        <div className="login-card">
          {profileError ? (
            <>
              <div className="error-box">Gagal menyiapkan akun: {profileError}</div>
              <p className="muted" style={{ lineHeight: 1.7 }}>Kemungkinan penyebab: baris profil untuk akun ini belum ada di tabel <code>profiles</code>, atau ada masalah aturan akses (RLS) di Supabase.</p>
              <button className="btn primary full" onClick={() => window.location.reload()}>Coba Lagi</button>
              <button className="btn outline full" style={{ marginTop: 8 }} onClick={() => supabase.auth.signOut()}>Keluar & Login Ulang</button>
            </>
          ) : (
            <p className="muted">Menyiapkan akun...</p>
          )}
        </div>
      </div>
    );
  }

  const session: Session = { id: profile.id, email: authUser.email ?? "", name: profile.name, role: profile.role };
  const isSuper = session.role === "superadmin";
  const canWrite = session.role !== "pengurus";

  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 2600);
  };

  // Guarded navigation: every setPage call in the app (sidebar, quick-action
  // buttons, "Input Pembayaran" shortcuts, etc.) should go through this so a
  // restricted page can't be reached from a button on a page a lower role IS
  // allowed to see.
  const goToPage = (target: Page) => {
    if (!canAccessPage(target, session.role)) {
      notify("Akun Anda tidak memiliki akses ke halaman tersebut.");
      return;
    }
    setPage(target);
  };

  const logout = () => {
    supabase.auth.signOut();
  };

  const changePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) { notify("Gagal mengubah password: " + error.message); return; }
    notify("Password berhasil diubah.");
    setShowPassword(false);
  };

  // Hanya Admin Super yang bisa memanggil ini secara berhasil — server
  // (aturan keamanan/RLS di Supabase) menolak permintaan ini dari peran lain,
  // jadi ini aman dipanggil bahkan kalau tombolnya suatu saat "bocor" tampil.
  const updateProfileRole = async (id: string, role: Role) => {
    const { error } = await supabase.from("profiles").update({ role }).eq("id", id);
    if (error) { notify("Gagal mengubah hak akses: " + error.message); return; }
    setProfiles((p) => p.map((x) => (x.id === id ? { ...x, role } : x)));
    notify("Hak akses pengguna berhasil diubah.");
  };

  return (
    <div className="app-shell">
      <Sidebar page={page} setPage={goToPage} session={session} settings={settings} onLogout={logout} />
      <main className="main-area">
        <Header session={session} settings={settings} page={page} onPassword={() => setShowPassword(true)} online={online} />
        <div className="content">
          {notice && <div className="toast">{notice}</div>}
          <PageRenderer
            page={page}
            session={session}
            settings={settings}
            setSettings={setSettings}
            students={students}
            setStudents={setStudents}
            types={types}
            setTypes={setTypes}
            transactions={transactions}
            setTransactions={setTransactions}
            profiles={profiles}
            updateProfileRole={updateProfileRole}
            canWrite={canWrite}
            isSuper={isSuper}
            notify={notify}
            setPage={goToPage}
          />
        </div>
      </main>
      {showPassword && <PasswordModal onClose={() => setShowPassword(false)} onSave={changePassword} />}
    </div>
  );
}

function Sidebar({ page, setPage, session, settings, onLogout }: { page: Page; setPage: (p: Page) => void; session: Session; settings: Settings; onLogout: () => void }) {
  const groups: { title: string; items: { id: Page; label: string; icon: string }[] }[] = [
    { title: "UTAMA", items: [{ id: "dashboard", label: "Dasbor", icon: "home" }] },
    { title: "DATA MASTER", items: [
      { id: "sekolah", label: "Data Pesantren", icon: "school" },
      { id: "siswa", label: "Data Santri", icon: "users" },
    ]},
    { title: "TRANSAKSI", items: [
      { id: "input", label: "Input Pembayaran", icon: "wallet" },
      { id: "transaksi", label: "Database Transaksi", icon: "list" },
      { id: "konfirmasi", label: "Konfirmasi Bayar", icon: "check" },
    ]},
    { title: "LAPORAN", items: [
      { id: "penerimaan", label: "Penerimaan", icon: "chart" },
      { id: "pelunasan", label: "Status Pelunasan", icon: "check" },
      { id: "tunggakan", label: "Tunggakan", icon: "alert" },
      { id: "laporan", label: "Laporan SPP", icon: "file" },
      { id: "laporan-lain", label: "Kas Masuk / Keluar", icon: "wallet" },
    ]},
    { title: "PENGATURAN", items: [
      { id: "backup", label: "Backup & Keamanan", icon: "download" },
      { id: "pengguna", label: "Pengguna & Akses", icon: "lock" },
    ]},
  ];

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo"><LogoMark settings={settings} /></div>
        <div>
          <strong>{settings.shortName}</strong>
          <small>{settings.tagline}</small>
        </div>
      </div>
      <div className="nav-scroll">
        {groups.map((g) => (
          <div className="nav-group" key={g.title}>
            <div className="nav-label">{g.title}</div>
            {g.items.filter((i) => canAccessPage(i.id, session.role)).map((item) => (
              <button key={item.id} className={`nav-item ${page === item.id ? "active" : ""}`} onClick={() => setPage(item.id)}>
                <Icon name={item.icon} size={17} /><span>{item.label}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="sidebar-footer">
        <div className="role-pill"><span className="status-dot" /> {session.name}</div><div className="version-pill">V7.2 · Offline Ready</div>
        <button className="nav-item logout" onClick={onLogout}><Icon name="logout" /> Keluar</button>
      </div>
      <div className="batik-strip" />
    </aside>
  );
}

function Header({ session, settings, page, onPassword, online }: { session: Session; settings: Settings; page: Page; onPassword: () => void; online: boolean }) {
  const roleName = session.role === "superadmin" ? "Administrator" : session.role === "bendahara" ? "Bendahara" : "Pengurus";
  const pageNames: Record<Page,string> = { dashboard:"Dasbor", sekolah:"Data Pesantren", siswa:"Data Santri", input:"Input Pembayaran", transaksi:"Database Transaksi", konfirmasi:"Konfirmasi Bayar", penerimaan:"Penerimaan", pelunasan:"Status Pelunasan", tunggakan:"Tunggakan", laporan:"Laporan SPP", "laporan-lain":"Kas Masuk / Keluar", backup:"Backup & Keamanan", pengguna:"Pengguna & Akses" };
  return (
    <header className="topbar">
      <div>
        <div className="breadcrumb">{pageNames[page]}</div>
        <div className="school-mini">{settings.schoolName}</div>
      </div>
      <div className="profile"><span className={`connection-pill ${online ? "online" : "offline"}`} title={online ? "Terhubung internet" : "Mode offline — data lokal tetap dapat digunakan"}><span className="connection-dot" />{online ? "ONLINE" : "OFFLINE"}</span>
        <div className="profile-text"><strong>{roleName}</strong><span>{session.name} · {new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" })}</span></div>
        <button className="avatar" onClick={onPassword} title="Ganti password">{session.name.charAt(0).toUpperCase()}</button>
      </div>
    </header>
  );
}

function AccessDenied({ setPage }: { setPage: (p: Page) => void }) {
  return (
    <div className="card" style={{ textAlign: "center", padding: "40px 20px" }}>
      <Icon name="lock" size={32} />
      <h3 style={{ marginTop: 12 }}>Akses Ditolak</h3>
      <p className="muted">Akun Anda tidak memiliki hak akses untuk membuka halaman ini.</p>
      <button className="btn primary" onClick={() => setPage("dashboard")}>Kembali ke Dasbor</button>
    </div>
  );
}

function PageRenderer(props: any) {
  const { page, session } = props;
  // Defense in depth: even if page state were ever set to a restricted page
  // by something other than goToPage, don't render it for this role.
  if (!canAccessPage(page, session.role)) {
    return <AccessDenied setPage={props.setPage} />;
  }
  switch (page) {
    case "dashboard": return <Dashboard {...props} />;
    case "sekolah": return <SchoolPage {...props} />;
    case "siswa": return <StudentsPage {...props} />;
    case "input": return <InputPayment {...props} />;
    case "transaksi": return <TransactionsPage {...props} />;
    case "konfirmasi": return <ConfirmPage {...props} />;
    case "penerimaan": return <ReceptionPage {...props} />;
    case "pelunasan": return <SettlementPage {...props} />;
    case "tunggakan": return <ArrearsPage {...props} />;
    case "laporan": return <ReportPage {...props} />;
    case "laporan-lain": return <OtherReports {...props} />;
    case "backup": return <BackupPage {...props} />;
    case "pengguna": return <UsersPage {...props} />;
    default: return <Dashboard {...props} />;
  }
}

function PageTitle({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-title"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function StatCard({ label, value, icon, tone = "green" }: { label: string; value: string; icon: string; tone?: string }) {
  return <div className={`stat-card ${tone}`}><div><span>{label}</span><strong>{value}</strong></div><div className="stat-icon"><Icon name={icon} size={22} /></div></div>;
}

function Dashboard({ students, types, transactions, settings, setPage, notify }: any) {
  const today = new Date().toISOString().slice(0, 10);
  const activeStudents = students.filter((s: Student) => s.status === "Aktif");
  const incoming = transactions.filter((t: Transaction) => t.direction === "in" && t.status !== "Dibatalkan");
  const outgoing = transactions.filter((t: Transaction) => t.direction === "out" && t.status !== "Dibatalkan");
  const monthIncoming = incoming.filter((t: Transaction) => t.month === currentMonth);
  const todayIncoming = incoming.filter((t: Transaction) => t.date === today);
  const totalIncome = incoming.reduce((sum: number, t: Transaction) => sum + t.amount, 0);
  const monthIncome = monthIncoming.reduce((sum: number, t: Transaction) => sum + t.amount, 0);
  const todayIncome = todayIncoming.reduce((sum: number, t: Transaction) => sum + t.amount, 0);
  const totalExpense = outgoing.reduce((sum: number, t: Transaction) => sum + t.amount, 0);
  const spp = types.find((t: PaymentType) => t.id === "spp") || types.find((t: PaymentType) => t.active);
  const sppAmount = spp?.amount || 0;
  const paidIds = new Set(monthIncoming.filter((t: Transaction) => t.typeId === "spp" && t.status === "Lunas").map((t: Transaction) => t.studentId));
  const unpaid = activeStudents.filter((s: Student) => !paidIds.has(s.id));
  const arrears = unpaid.length * sppAmount;

  const monthSeries = useMemo(() => {
    const result: { key: string; label: string; total: number }[] = [];
    const base = new Date();
    base.setDate(1);
    for (let i = 11; i >= 0; i--) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = d.toLocaleDateString("id-ID", { month: "short", year: "2-digit" });
      result.push({ key, label, total: incoming.filter((t: Transaction) => t.month === key).reduce((sum: number, t: Transaction) => sum + t.amount, 0) });
    }
    return result;
  }, [transactions]);
  const chartMax = Math.max(...monthSeries.map((m) => m.total), 1);
  const chartPoints = monthSeries.map((m, i) => {
    const x = (i / Math.max(monthSeries.length - 1, 1)) * 760 + 20;
    const y = 210 - (m.total / chartMax) * 180;
    return `${x},${y}`;
  }).join(" ");
  const areaPoints = `20,210 ${chartPoints} 780,210`;
  const byType = types.map((type: PaymentType) => ({ type, total: incoming.filter((t: Transaction) => t.typeId === type.id).reduce((sum: number, t: Transaction) => sum + t.amount, 0) })).filter((x: any) => x.total > 0);
  const otherTotal = Math.max(totalIncome - (byType.find((x: any) => x.type.id === "spp")?.total || 0), 0);
  const donutTotal = Math.max(totalIncome, 1);
  const sppDeg = ((byType.find((x: any) => x.type.id === "spp")?.total || 0) / donutTotal) * 360;
  const donutBackground = totalIncome ? `conic-gradient(#2eae97 0 ${sppDeg}deg, #64a6d8 ${sppDeg}deg 360deg)` : "#dfe9e6";
  const recent = [...transactions].sort((a: Transaction, b: Transaction) => `${b.date}-${b.id}`.localeCompare(`${a.date}-${a.id}`)).slice(0, 6);

  return <div className="dashboard-page">
    <PageTitle title="Dasbor" subtitle={`Ringkasan administrasi pembayaran ${settings.shortName}`} action={<button className="btn outline" onClick={() => window.print()}><Icon name="print" /> Cetak</button>} />
    <div className="stats-grid">
      <StatCard label="Penerimaan Hari Ini" value={money(todayIncome)} icon="wallet" tone="green" />
      <StatCard label="Penerimaan Bulan Ini" value={money(monthIncome)} icon="chart" tone="blue" />
      <StatCard label="Total Penerimaan" value={money(totalIncome)} icon="file" tone="green2" />
      <StatCard label="Sisa Tunggakan SPP" value={money(arrears)} icon="users" tone="blue2" />
    </div>

    <div className="dashboard-grid">
      <section className="card chart-card">
        <div className="card-head"><div><h3>Tren Penerimaan 12 Bulan</h3><small>Data transaksi masuk</small></div><div className="filters"><input type="month" defaultValue={currentMonth} /><button className="btn small primary">Filter</button></div></div>
        <div className="fake-chart">
          <div className="y-labels"><span>{money(chartMax)}</span><span>{money(Math.round(chartMax / 2))}</span><span>Rp 0</span></div>
          <div className="chart-area">
            <div className="gridline" /><div className="gridline second" /><div className="gridline third" />
            <svg viewBox="0 0 800 260" preserveAspectRatio="none" aria-label="Grafik penerimaan">
              <polygon fill="rgba(46,174,151,.12)" points={areaPoints} />
              <polyline fill="none" stroke="#2eae97" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" points={chartPoints} />
              {monthSeries.map((m, i) => { const x=(i / Math.max(monthSeries.length-1,1))*760+20; const y=210-(m.total/chartMax)*180; return <circle key={m.key} cx={x} cy={y} r="4" fill="#fff" stroke="#2eae97" strokeWidth="3"/>; })}
            </svg>
            <div className="x-labels">{monthSeries.map((m) => <span key={m.key}>{m.label}</span>)}</div>
          </div>
        </div>
      </section>

      <section className="card donut-card">
        <div className="card-head"><h3>Detail Penerimaan per Jenis</h3></div>
        <div className="donut" style={{ background: donutBackground }}><div className="donut-hole">{money(totalIncome)}</div></div>
        <div className="legend">
          <span><span><i className="dot green" /> SPP</span><b>{money(byType.find((x:any)=>x.type.id === "spp")?.total || 0)}</b></span>
          <span><span><i className="dot blue" /> Lainnya</span><b>{money(otherTotal)}</b></span>
        </div>
      </section>

      <section className="card table-card">
        <div className="card-head"><h3>Transaksi Terbaru</h3><button className="link-btn" onClick={() => setPage("transaksi")}>Lihat semua</button></div>
        <TransactionTable transactions={recent} students={students} types={types} compact />
      </section>

      <section className="card quick-card">
        <div className="card-head"><h3>Menu Cepat</h3></div>
        <button className="quick-btn green" onClick={() => setPage("input")}><Icon name="wallet" /> Input Pembayaran</button>
        <button className="quick-btn light" onClick={() => setPage("siswa")}><Icon name="users" /> Data Santri</button>
        <button className="quick-btn blue" onClick={() => setPage("tunggakan")}><Icon name="alert" /> Peringatan Belum Bayar <b>{unpaid.length}</b></button>
        <div className="unpaid-box"><strong>{unpaid.length}</strong><span>santri belum membayar SPP {monthLabel(currentMonth)}</span></div>
      </section>
    </div>

    <div className="bottom-summary">
      <div><span>Jumlah Santri Aktif</span><strong>{activeStudents.length}</strong></div>
      <div><span>Sudah Bayar SPP</span><strong className="green-text">{paidIds.size}</strong></div>
      <div><span>Belum Bayar</span><strong className="red-text">{unpaid.length}</strong></div>
      <div><span>Saldo Kas Bersih</span><strong>{money(totalIncome - totalExpense)}</strong></div>
    </div>
  </div>;
}
function TransactionTable({ transactions, students, types, compact = false, canWrite = false, onEdit, onDelete }: { transactions: Transaction[]; students: Student[]; types: PaymentType[]; compact?: boolean; canWrite?: boolean; onEdit?: (t: Transaction) => void; onDelete?: (t: Transaction) => void }) {
  const showActions = canWrite && !compact && (onEdit || onDelete);
  return <div className="table-wrap"><table><thead><tr><th>NO TRANSAKSI</th><th>TANGGAL</th><th>SANTRI</th><th>JENIS</th><th>METODE</th><th>TOTAL</th><th>STATUS</th>{showActions && <th>AKSI</th>}</tr></thead><tbody>
    {transactions.length ? transactions.map((t) => {
      const s = students.find((x)=>x.id===t.studentId);
      const ty = types.find((x)=>x.id===t.typeId);
      const isLunas = t.status === "Lunas";
      const badgeTone = t.status === "Dibatalkan" ? "danger" : isLunas ? "success" : "warning";
      return <tr key={t.id}><td><b>{t.id}</b></td><td>{new Date(t.date).toLocaleDateString("id-ID")}</td><td>{s?.name || "-" }<small>{s?.className}</small></td><td>{ty?.name || t.note}</td><td>{t.method}</td><td className={t.direction==="out" ? "red-text" : "green-text"}>{t.direction==="out"?"- ":""}{money(t.amount)}</td><td><span className={`badge ${badgeTone}`}>{t.status}</span></td>
        {showActions && <td className="table-actions">
          <button type="button" className="btn small outline" disabled={t.status === "Dibatalkan"} title={t.status === "Dibatalkan" ? "Transaksi dibatalkan" : "Edit transaksi"} onClick={()=>onEdit?.(t)}><Icon name="edit" size={14}/></button>
          <button type="button" className="btn small outline danger-outline" disabled={t.status === "Dibatalkan"} title="Batalkan transaksi (void)" onClick={()=>onDelete?.(t)}><Icon name="trash" size={14}/></button>
        </td>}
      </tr>
    }) : <tr><td colSpan={showActions ? 8 : 7} className="empty">Belum ada transaksi.</td></tr>}
  </tbody></table></div>;
}

function EditTransactionModal({ transaction, students, types, onClose, onSave }: { transaction: Transaction; students: Student[]; types: PaymentType[]; onClose: () => void; onSave: (t: Transaction) => void }) {
  const [form, setForm] = useState({
    date: transaction.date.slice(0, 10),
    studentId: transaction.studentId,
    typeId: transaction.typeId,
    month: transaction.month,
    amount: transaction.amount,
    method: transaction.method,
    note: transaction.note,
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (Number(form.amount) <= 0) return;
    onSave({ ...transaction, ...form, date: form.date, amount: Number(form.amount) });
  }
  return (
    <Modal title={`Edit Transaksi ${transaction.id}`} onClose={onClose}>
      <form onSubmit={submit} className="form-grid">
        {transaction.studentId !== "-" && <label>Santri<select value={form.studentId} onChange={e=>setForm({...form, studentId: e.target.value})}>{students.map((s:Student)=><option key={s.id} value={s.id}>{s.nis} — {s.name}</option>)}</select></label>}
        {transaction.studentId !== "-" && <label>Jenis Pembayaran<select value={form.typeId} onChange={e=>setForm({...form, typeId: e.target.value})}>{types.map((t:PaymentType)=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
        <label>Tanggal<input type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
        {transaction.studentId !== "-" && <label>Bulan Pembayaran<input type="month" value={form.month} onChange={e=>setForm({...form,month:e.target.value})}/></label>}
        <label>Nominal<input type="number" min="0" value={form.amount} onChange={e=>setForm({...form,amount:Number(e.target.value)})}/></label>
        {transaction.studentId !== "-" && <label>Metode Pembayaran<select value={form.method} onChange={e=>setForm({...form,method:e.target.value})}><option>Tunai</option><option>Transfer</option><option>QRIS</option><option>VA</option></select></label>}
        <label>Keterangan<input value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
        <p className="muted" style={{fontSize:9,gridColumn:"1 / -1"}}>Perubahan akan dicatat di catatan transaksi sebagai riwayat. Transaksi yang sudah dibatalkan tidak dapat diedit.</p>
        <div className="modal-actions"><button type="button" className="btn outline" onClick={onClose}>Batal</button><button className="btn primary">Simpan Perubahan</button></div>
      </form>
    </Modal>
  );
}

function StudentsPage({ students, setStudents, notify, canWrite }: any) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const blank = { nis:"", name:"", gender:"" as const, className:"", room:"", waliName:"", waliPhone:"", address:"", status:"Aktif" as StudentStatus };
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<Student | null>(null);

  const filtered = students.filter((s:Student)=>`${s.nis} ${s.name} ${s.className} ${s.room} ${s.waliName} ${s.waliPhone}`.toLowerCase().includes(search.toLowerCase()));

  function openAdd(){ setForm(blank); setEditing(null); setOpen(true); }
  function openEdit(s:Student){ setForm({...s}); setEditing(s); setOpen(true); }
  function submit(e:FormEvent) {
    e.preventDefault();
    if (!form.name || !form.nis) return;
    if (editing) {
      setStudents((p:Student[])=>p.map(x=>x.id===editing.id?{...editing,...form}:x));
      notify("Data santri berhasil diperbarui.");
    } else {
      const id = `S-${Date.now()}`;
      setStudents((p:Student[])=>[...p,{id,...form}]);
      notify("Data santri berhasil ditambahkan.");
    }
    setOpen(false);
  }

  return <div>
    <PageTitle title="Data Santri" subtitle="Kelola data santri dan status mondok" action={canWrite && <button className="btn primary" onClick={openAdd}><Icon name="plus" /> Tambah Santri</button>} />
    <div className="card">
      <div className="toolbar"><div className="search"><Icon name="search" /><input placeholder="Cari NIS, nama, kelas, kamar, wali..." value={search} onChange={e=>setSearch(e.target.value)} /></div><span className="muted">{filtered.length} data · {students.filter((s:Student)=>s.status==="Aktif").length} aktif</span></div>
      <div className="table-wrap"><table><thead><tr><th>NIS</th><th>NAMA SANTRI</th><th>KELAMIN</th><th>KELAS</th><th>KAMAR</th><th>WALI / WHATSAPP</th><th>STATUS</th>{canWrite&&<th>AKSI</th>}</tr></thead>
      <tbody>{filtered.map((s:Student)=><tr key={s.id}><td>{s.nis}</td><td><b>{s.name}</b><small>{s.address || "Alamat belum diisi"}</small></td><td>{s.gender || "-"}</td><td>{s.className || "-"}</td><td>{s.room || "-"}</td><td>{s.waliName || "-"}<small>{s.waliPhone || "No. WhatsApp belum diisi"}</small></td><td><span className={`badge ${s.status==="Aktif"?"success":s.status==="Lulus"?"warning":"danger"}`}>{s.status}</span></td>{canWrite&&<td><button className="btn small outline" onClick={()=>openEdit(s)}><Icon name="edit" size={14}/> Edit</button></td>}</tr>)}</tbody></table></div>
    </div>
    {open && <Modal title={editing ? "Edit Data Santri" : "Tambah Data Santri"} onClose={()=>setOpen(false)}>
      <form onSubmit={submit} className="form-grid">
        <label>NIS<input required value={form.nis} onChange={e=>setForm({...form,nis:e.target.value})}/></label>
        <label>Nama Santri<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
        <label>Jenis Kelamin<select value={form.gender} onChange={e=>setForm({...form,gender:e.target.value as Student["gender"]})}><option value="">Pilih</option><option>Laki-laki</option><option>Perempuan</option></select></label>
        <label>Kelas<input value={form.className} onChange={e=>setForm({...form,className:e.target.value})}/></label>
        <label>Kamar<input value={form.room} onChange={e=>setForm({...form,room:e.target.value})}/></label>
        <label>Status Santri<select value={form.status} onChange={e=>setForm({...form,status:e.target.value as StudentStatus})}><option>Aktif</option><option>Pulang</option><option>Keluar</option><option>Lulus</option><option>Nonaktif</option></select></label>
        <label>Nama Wali<input value={form.waliName} onChange={e=>setForm({...form,waliName:e.target.value})}/></label>
        <label>WhatsApp Wali<input value={form.waliPhone} onChange={e=>setForm({...form,waliPhone:e.target.value})}/></label>
        <label style={{gridColumn:"1 / -1"}}>Alamat<textarea style={{border:"1px solid #d7e3e0",borderRadius:7,minHeight:80,padding:10,fontSize:11,resize:"vertical"}} value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></label>
        <div className="modal-actions"><button type="button" className="btn outline" onClick={()=>setOpen(false)}>Batal</button><button className="btn primary">{editing ? "Simpan Perubahan" : "Simpan Santri"}</button></div>
      </form>
    </Modal>}
  </div>;
}

function InputPayment({ students, types, transactions, setTransactions, notify, settings }: any) {
  const activeTypes = types.filter((t:PaymentType)=>t.active);
  const [studentId, setStudentId] = useState(students[0]?.id || "");
  const [typeId, setTypeId] = useState(activeTypes[0]?.id || "");
  const [month, setMonth] = useState(currentMonth);
  const [amount, setAmount] = useState(activeTypes[0]?.amount || 0);
  const [method, setMethod] = useState("Tunai");
  const [note, setNote] = useState("");
  const [paper, setPaper] = useState<"58mm"|"80mm">("80mm");
  useEffect(()=>{ const t=activeTypes.find((x:PaymentType)=>x.id===typeId); if(t) setAmount(t.amount); },[typeId, types.length]);
  const student = students.find((s:Student)=>s.id===studentId);
  const type = types.find((t:PaymentType)=>t.id===typeId);
  function submit(e:FormEvent) {
    e.preventDefault();
    if (!studentId || !typeId || Number(amount) <= 0) { notify("Lengkapi santri, jenis pembayaran dan nominal."); return; }
    const duplicate = (transactions as Transaction[]).some(t => t.direction === "in" && t.status === "Lunas" && t.status !== "Dibatalkan" && t.studentId === studentId && t.typeId === typeId && t.month === month);
    if (duplicate && typeId === "spp") { if (!window.confirm("SPP untuk santri dan periode ini sudah tercatat. Tetap simpan pembayaran kedua?")) return; }
    const status: "Lunas" | "Menunggu" = method === "Tunai" ? "Lunas" : "Menunggu";
    const tx: Transaction = { id:`TRX-${dateId()}-${String(transactions.length+1).padStart(4,"0")}`, date:new Date().toISOString().slice(0,10), studentId, typeId, month, amount:Number(amount), method, direction:"in", note:note || "Pembayaran", status };
    setTransactions((p:Transaction[])=>[...p,tx]);
    notify(status === "Lunas" ? "Pembayaran tunai berhasil dicatat." : "Pembayaran tercatat, menunggu konfirmasi Bendahara.");
    setNote("");
    window.setTimeout(()=>printThermalReceipt({settings,student,type,amount,month,method,transactionId:tx.id,date:tx.date,paper}),120);
  }
  return <div>
    <PageTitle title="Input Pembayaran" subtitle="Catat penerimaan pembayaran santri" />
    <div className="form-layout">
      <section className="card form-card"><div className="card-head"><h3>Form Pembayaran</h3><span className="badge success">PEMBAYARAN MASUK</span></div>
        <form onSubmit={submit} className="form-grid">
          <label>Santri<select value={studentId} onChange={e=>setStudentId(e.target.value)}>{students.filter((s:Student)=>s.status==="Aktif").map((s:Student)=><option key={s.id} value={s.id}>{s.nis} — {s.name} ({s.className})</option>)}</select></label>
          <label>Jenis Pembayaran<select value={typeId} onChange={e=>setTypeId(e.target.value)}>{activeTypes.map((t:PaymentType)=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Bulan Pembayaran<input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
          <label>Nominal<input type="number" min="0" value={amount} onChange={e=>setAmount(Number(e.target.value))}/></label>
          <label>Metode Pembayaran<select value={method} onChange={e=>setMethod(e.target.value)}><option>Tunai</option><option>Transfer</option><option>QRIS</option><option>VA</option></select></label>
          <label>Catatan<input value={note} onChange={e=>setNote(e.target.value)} placeholder="Opsional"/></label>
          <div className="payment-total"><span>Total Dibayar</span><strong>{money(Number(amount))}</strong></div>
          <div className="print-options"><label>Ukuran Printer Thermal<select value={paper} onChange={e=>setPaper(e.target.value as "58mm"|"80mm")}><option value="80mm">80 mm (umum)</option><option value="58mm">58 mm (mini)</option></select></label><span>Struk dicetak sebagai 1 lembar kecil, bukan seluruh halaman.</span></div>
          <button className="btn primary big" type="submit"><Icon name="print" /> Simpan & Cetak Struk</button>
        </form>
      </section>
      <ReceiptPreview settings={settings} student={student} type={type} amount={Number(amount)} month={month} method={method} paper={paper} />
    </div>
  </div>;
}

function ReceiptPreview({ settings, student, type, amount, month, method, paper }: any) {
  return <section className="card receipt-card"><div className="card-head"><h3>Preview Struk Thermal</h3><button className="btn small outline" onClick={()=>printThermalReceipt({settings,student,type,amount,month,method,transactionId:"PREVIEW",date:new Date().toISOString().slice(0,10),paper})}><Icon name="print"/> Cetak Struk</button></div><div className={`receipt receipt-${paper.replace("mm","")}`}><div className="receipt-head"> <LogoMark settings={settings} className="receipt-logo-img"/><strong>{settings.schoolName}</strong><small>{settings.address}</small><small>{settings.phone}</small><small>Bukti Pembayaran Resmi</small></div><div className="receipt-line"/><div className="receipt-row"><span>Santri</span><b>{student?.name || "-"}</b></div><div className="receipt-row"><span>NIS</span><b>{student?.nis || "-"}</b></div><div className="receipt-row"><span>Pembayaran</span><b>{type?.name || "-"}</b></div><div className="receipt-row"><span>Periode</span><b>{monthLabel(month)}</b></div><div className="receipt-row"><span>Metode</span><b>{method}</b></div><div className="receipt-total"><span>TOTAL</span><strong>{money(amount)}</strong></div><div className="receipt-foot">Terima kasih atas pembayaran Anda.<br/>Semoga menjadi amal yang bermanfaat.</div></div></section>;
}

function TransactionsPage({ transactions, students, types, canWrite, setTransactions, notify, session }: any) {
  const [direction, setDirection] = useState<"all"|"in"|"out">("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Transaction | null>(null);
  const filtered = transactions.filter((t:Transaction)=>(direction==="all"||t.direction===direction) && `${t.id} ${students.find((s:Student)=>s.id===t.studentId)?.name || ""}`.toLowerCase().includes(search.toLowerCase()));
  function handleDelete(t: Transaction) {
    if (t.status === "Dibatalkan") return;
    if (!window.confirm(`Batalkan transaksi ${t.id}? Data tetap disimpan sebagai riwayat.`)) return;
    const stamp = new Date().toLocaleString("id-ID");
    const actor = session?.name || session?.email || "Pengguna";
    const history = `${t.note || ""}\n[VOID ${stamp}] ${actor}: Transaksi dibatalkan.`;
    setTransactions((p: Transaction[]) => p.map(x => x.id === t.id ? { ...x, status:"Dibatalkan", note:history } : x));
    notify("Transaksi dibatalkan. Data tidak dihapus.");
  }
  function handleSaveEdit(updated: Transaction) {
    const old = transactions.find(x=>x.id===updated.id);
    if (!old || old.status === "Dibatalkan") return;
    const stamp = new Date().toLocaleString("id-ID");
    const actor = session?.name || session?.email || "Pengguna";
    const history = `${updated.note || ""}\n[EDIT ${stamp}] ${actor}: ${old.amount !== updated.amount ? `${money(old.amount)} → ${money(updated.amount)}` : "Data transaksi diperbarui"}.`;
    const status: "Lunas" | "Menunggu" | "Dibatalkan" = updated.method === "Tunai" ? "Lunas" : "Menunggu";
    setTransactions((p: Transaction[]) => p.map(x => x.id === updated.id ? { ...updated, status, note:history } : x));
    notify("Transaksi berhasil diperbarui.");
    setEditing(null);
  }
  return <div><PageTitle title="Database Transaksi" subtitle="Seluruh arus uang masuk dan keluar" action={<div className="actions"><button className="btn outline" onClick={()=>downloadCsv(`transaksi-${dateId()}.csv`, [["ID","Tanggal","Santri","Jenis","Metode","Arah","Nominal","Status"], ...filtered.map((t:Transaction)=>[t.id,t.date,students.find((s:Student)=>s.id===t.studentId)?.name||"Kas",types.find((x:PaymentType)=>x.id===t.typeId)?.name||t.note,t.method,t.direction,t.amount.toString(),t.status])])}><Icon name="download"/> CSV</button><button className="btn outline" onClick={()=>window.print()}><Icon name="print"/> Cetak</button></div>}/><div className="card"><div className="toolbar"><div className="search"><Icon name="search"/><input placeholder="Cari transaksi atau nama..." value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="segmented"><button className={direction==="all"?"active":""} onClick={()=>setDirection("all")}>Semua</button><button className={direction==="in"?"active":""} onClick={()=>setDirection("in")}>Uang Masuk</button><button className={direction==="out"?"active":""} onClick={()=>setDirection("out")}>Uang Keluar</button></div></div><TransactionTable transactions={filtered} students={students} types={types} canWrite={canWrite} onEdit={(t:Transaction)=>setEditing(t)} onDelete={handleDelete}/></div>
    {editing && <EditTransactionModal transaction={editing} students={students} types={types} onClose={()=>setEditing(null)} onSave={handleSaveEdit} />}
  </div>;
}

function ConfirmPage({ transactions, setTransactions, students, types, notify }: any) {
  const pending = transactions.filter((t:Transaction)=>t.status==="Menunggu");
  return <div><PageTitle title="Konfirmasi Bayar" subtitle="Verifikasi pembayaran yang menunggu konfirmasi"/><div className="card"><TransactionTable transactions={pending} students={students} types={types}/>{pending.length===0 && <div className="empty large">Tidak ada pembayaran yang menunggu konfirmasi.</div>}{pending.length>0 && <div className="confirm-list">{pending.map((t:Transaction)=><div className="confirm-row" key={t.id}><div><b>{t.id}</b><span>{students.find((s:Student)=>s.id===t.studentId)?.name} · {money(t.amount)}</span></div><button className="btn primary small" onClick={()=>{setTransactions((p:Transaction[])=>p.map(x=>x.id===t.id?{...x,status:"Lunas"}:x));notify("Pembayaran dikonfirmasi.");}}>Konfirmasi</button></div>)}</div>}</div></div>;
}

function ReceptionPage({ transactions, students, types }: any) {
  const income = transactions.filter((t:Transaction)=>t.direction==="in" && t.status!=="Dibatalkan");
  const total = income.reduce((s:number,t:Transaction)=>s+t.amount,0);
  const month = income.filter((t:Transaction)=>t.month===currentMonth).reduce((s:number,t:Transaction)=>s+t.amount,0);
  return <div><PageTitle title="Penerimaan" subtitle="Rekap otomatis uang masuk"/><div className="stats-grid three"><StatCard label="Total Penerimaan" value={money(total)} icon="wallet"/><StatCard label="Bulan Ini" value={money(month)} icon="chart" tone="blue"/><StatCard label="Jumlah Transaksi" value={String(income.length)} icon="list" tone="green2"/></div><div className="card"><div className="card-head"><h3>Penerimaan per Jenis Pembayaran</h3><button className="btn outline" onClick={()=>window.print()}><Icon name="print"/> Cetak</button></div><table className="summary-table"><tbody>{types.map((ty:PaymentType)=><tr key={ty.id}><td>{ty.name}</td><td>{income.filter((t:Transaction)=>t.typeId===ty.id).length} transaksi</td><td><b>{money(income.filter((t:Transaction)=>t.typeId===ty.id).reduce((s:number,t:Transaction)=>s+t.amount,0))}</b></td></tr>)}</tbody></table></div></div>;
}

function SettlementPage({ students, transactions, types }: any) {
  const [filter, setFilter] = useState<"Semua" | "Lunas" | "Menunggu" | "Belum Lunas">("Semua");
  const spp = types.find((t: PaymentType) => t.id === "spp")?.amount || 0;

  const getStatus = (studentId: string): "Lunas" | "Menunggu" | "Belum Lunas" => {
    const rows = transactions.filter((t: Transaction) =>
      t.direction === "in" && t.month === currentMonth && t.typeId === "spp" && t.studentId === studentId
    );
    if (rows.some((t: Transaction) => t.status === "Lunas")) return "Lunas";
    if (rows.some((t: Transaction) => t.status === "Menunggu")) return "Menunggu";
    return "Belum Lunas";
  };

  const activeStudents = students.filter((s: Student) => s.status === "Aktif");
  const counts = activeStudents.reduce((acc: Record<string, number>, s: Student) => {
    const status = getStatus(s.id);
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, { Lunas: 0, Menunggu: 0, "Belum Lunas": 0 });

  const rows = activeStudents.filter((s: Student) => filter === "Semua" || getStatus(s.id) === filter);

  return (
    <div>
      <PageTitle title="Status Pelunasan" subtitle={`Status SPP ${monthLabel(currentMonth)}`} />
      <div className="card settlement-card">
        <div className="settlement-toolbar">
          <div>
            <h3 className="settlement-heading">Filter Status Pembayaran</h3>
            <p className="settlement-help">Pilih status untuk melihat daftar santri secara lebih cepat.</p>
          </div>
          <div className="settlement-filter" role="tablist" aria-label="Filter status pelunasan">
            {(["Semua", "Lunas", "Menunggu", "Belum Lunas"] as const).map((item) => (
              <button key={item} type="button" className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>
                {item === "Menunggu" ? "MENUNGGU KONFIRMASI" : item.toUpperCase()}
                <b>{item === "Semua" ? activeStudents.length : counts[item]}</b>
              </button>
            ))}
          </div>
        </div>

        <div className="status-banner settlement-summary">
          <div className="settlement-stat success"><strong>{counts["Lunas"]}</strong><span>LUNAS</span></div>
          <div className="settlement-stat warning"><strong>{counts["Menunggu"]}</strong><span>MENUNGGU KONFIRMASI</span></div>
          <div className="settlement-stat danger"><strong>{counts["Belum Lunas"]}</strong><span>BELUM LUNAS</span></div>
          <div className="settlement-stat"><strong>{activeStudents.length}</strong><span>TOTAL SANTRI</span></div>
        </div>

        <div className="settlement-table-head">
          <div>
            <strong>{filter === "Semua" ? "Semua Santri" : `Santri ${filter === "Menunggu" ? "Menunggu Konfirmasi" : filter}`}</strong>
            <span>{rows.length} santri · Patokan SPP {money(spp)}</span>
          </div>
        </div>

        <div className="table-wrap">
          <table className="status-table">
            <thead><tr><th>NIS</th><th>NAMA SANTRI</th><th>KELAS</th><th>STATUS PEMBAYARAN</th><th>NOMINAL PATOKAN</th></tr></thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={5} className="empty large">Tidak ada santri pada status ini.</td></tr>
              ) : rows.map((s: Student) => {
                const status = getStatus(s.id);
                const cls = status === "Lunas" ? "success" : status === "Menunggu" ? "warning" : "danger";
                const label = status === "Menunggu" ? "MENUNGGU KONFIRMASI" : status.toUpperCase();
                return <tr key={s.id}><td>{s.nis}</td><td><b>{s.name}</b></td><td>{s.className}</td><td><span className={`badge ${cls} settlement-badge`}>{label}</span></td><td>{money(spp)}</td></tr>;
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ArrearsPage({ students, transactions, types, setPage }: any) {
  const paid = new Set(transactions.filter((t:Transaction)=>t.direction==="in"&&t.month===currentMonth&&t.typeId==="spp"&&t.status==="Lunas").map((t:Transaction)=>t.studentId));
  const unpaid = students.filter((s:Student)=>s.status==="Aktif"&&!paid.has(s.id));
  const spp = types.find((t:PaymentType)=>t.id==="spp")?.amount||0;
  return <div><PageTitle title="Tunggakan" subtitle="Peringatan otomatis santri yang belum membayar SPP" action={<button className="btn primary" onClick={()=>setPage("input")}><Icon name="wallet"/> Input Pembayaran</button>}/><div className="warning-banner"><Icon name="alert" size={28}/><div><strong>{unpaid.length} santri belum membayar</strong><span>Periode {monthLabel(currentMonth)} · Estimasi tunggakan {money(unpaid.length*spp)}</span></div></div><div className="card"><div className="card-head"><h3>Daftar Belum Bayar</h3><button className="btn outline" onClick={()=>window.print()}><Icon name="print"/> Cetak</button></div><table className="status-table"><thead><tr><th>NIS</th><th>NAMA</th><th>KELAS</th><th>KAMAR</th><th>TAGIHAN</th><th>STATUS</th></tr></thead><tbody>{unpaid.map((s:Student)=><tr key={s.id}><td>{s.nis}</td><td><b>{s.name}</b></td><td>{s.className}</td><td>{s.room}</td><td>{money(spp)}</td><td><span className="badge danger">BELUM BAYAR</span></td></tr>)}</tbody></table></div></div>;
}

function ReportPage({ transactions, students, types }: any) {
  const [month, setMonth] = useState(currentMonth);
  const rows = students.map((s:Student)=>({s, tx:transactions.filter((t:Transaction)=>t.studentId===s.id&&t.month===month&&t.direction==="in"&&t.status!=="Dibatalkan"), total:transactions.filter((t:Transaction)=>t.studentId===s.id&&t.month===month&&t.direction==="in"&&t.status!=="Dibatalkan").reduce((a:number,b:Transaction)=>a+b.amount,0)}));
  return <div><PageTitle title="Laporan SPP" subtitle="Rekap pembayaran per santri" action={<div className="actions"><input type="month" value={month} onChange={e=>setMonth(e.target.value)}/><div className="actions"><button className="btn outline" onClick={()=>downloadCsv(`laporan-spp-${month}.csv`, [["NIS","Nama Santri","Kelas","Jenis","Total Bayar","Status"], ...rows.map((r:any)=>[r.s.nis,r.s.name,r.s.className,r.tx.map((x:Transaction)=>types.find((t:PaymentType)=>t.id===x.typeId)?.name).join("; ")||"-",r.total.toString(),r.total>0?"TERCATAT":"BELUM BAYAR"])])}><Icon name="download"/> CSV</button><button className="btn outline" onClick={()=>window.print()}><Icon name="print"/> Cetak</button></div></div>}/><div className="card"><div className="report-head"><div><strong>{monthLabel(month)}</strong><span>{students.length} santri terdata</span></div><div><strong>{money(rows.reduce((a:any,r:any)=>a+r.total,0))}</strong><span>Total penerimaan</span></div></div><table className="status-table"><thead><tr><th>NIS</th><th>NAMA</th><th>KELAS</th><th>JENIS</th><th>TOTAL BAYAR</th><th>STATUS</th></tr></thead><tbody>{rows.map((r:any)=><tr key={r.s.id}><td>{r.s.nis}</td><td><b>{r.s.name}</b></td><td>{r.s.className}</td><td>{r.tx.map((x:Transaction)=>types.find((t:PaymentType)=>t.id===x.typeId)?.name).join(", ")||"-"}</td><td>{money(r.total)}</td><td><span className={`badge ${r.total>0?"success":"danger"}`}>{r.total>0?"TERCATAT":"BELUM BAYAR"}</span></td></tr>)}</tbody></table></div></div>;
}

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function OtherReports({ transactions, setTransactions, notify, canWrite, session }: any) {
  const [form, setForm] = useState({ date:new Date().toISOString().slice(0,10), type:"out", amount:"", note:"" });
  const [editing, setEditing] = useState<Transaction | null>(null);
  const rows = (transactions as Transaction[]).filter(t => t.studentId === "-" && t.typeId === "-").slice().reverse();

  function add(e:FormEvent) {
    e.preventDefault();
    if (!form.amount || Number(form.amount) <= 0 || !form.note) return;
    const tx: Transaction = {id:`KAS-${dateId()}-${String(transactions.length+1).padStart(4,"0")}`,date:form.date,studentId:"-",typeId:"-",month:form.date.slice(0,7),amount:Number(form.amount),method:"Kas",direction:form.type as "in"|"out",note:form.note,status:"Lunas"};
    setTransactions((p:Transaction[])=>[...p,tx]);
    setForm({...form,amount:"",note:""});
    notify?.(tx.direction === "in" ? "Kas masuk berhasil dicatat." : "Kas keluar berhasil dicatat.");
  }
  function save(updated:Transaction){
    const old = (transactions as Transaction[]).find(x=>x.id===updated.id);
    if(!old) return;
    const stamp = new Date().toLocaleString("id-ID");
    const actor = session?.name || session?.email || "Pengguna";
    const history = `${updated.note || ""}\n[EDIT ${stamp}] ${actor}: ${money(old.amount)} → ${money(updated.amount)}.`;
    setTransactions((p:Transaction[])=>p.map(x=>x.id===updated.id?{...updated,note:history,status:"Lunas"}:x));
    setEditing(null); notify?.("Transaksi kas berhasil diperbarui.");
  }
  function voidTx(r:Transaction){
    if(!window.confirm(`Batalkan ${r.id}? Data tetap tersimpan dalam riwayat.`)) return;
    const stamp = new Date().toLocaleString("id-ID");
    const actor = session?.name || session?.email || "Pengguna";
    setTransactions((p:Transaction[])=>p.map(x=>x.id===r.id?{...x,status:"Dibatalkan",note:`${x.note}\n[VOID ${stamp}] ${actor}: Dibatalkan.`}:x));
    notify?.("Transaksi kas dibatalkan.");
  }

  const validCash = (transactions as Transaction[]).filter(t=>t.studentId==="-" && t.status!=="Dibatalkan");
  return <div><PageTitle title="Kas Masuk / Keluar" subtitle="Uang masuk & keluar di luar pembayaran santri"/>
    <div className="stats-grid three">
      <StatCard label="Kas Masuk" value={money(validCash.filter(t=>t.direction==="in").reduce((a,t)=>a+t.amount,0))} icon="wallet"/>
      <StatCard label="Kas Keluar" value={money(validCash.filter(t=>t.direction==="out").reduce((a,t)=>a+t.amount,0))} icon="chart" tone="blue"/>
      <StatCard label="Saldo Kas" value={money(validCash.reduce((a,t)=>a+(t.direction==="in"?t.amount:-t.amount),0))} icon="file" tone="green2"/>
    </div>
    <div className="form-layout">
      <section className="card"><div className="card-head"><h3>Input Kas</h3></div><form className="form-grid" onSubmit={add}>
        <label>Tanggal<input type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
        <label>Arus<select value={form.type} onChange={e=>setForm({...form,type:e.target.value})}><option value="out">Uang Keluar</option><option value="in">Uang Masuk</option></select></label>
        <label>Nominal<input required type="number" min="1" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
        <label>Keterangan<input required value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
        <button className="btn primary big" disabled={!canWrite}>Simpan Kas</button>
      </form></section>
      <section className="card"><div className="card-head"><h3>Kas Terbaru</h3></div><div className="table-wrap"><table><thead><tr><th>TANGGAL</th><th>ARUS</th><th>KETERANGAN</th><th>NOMINAL</th>{canWrite&&<th>AKSI</th>}</tr></thead><tbody>{rows.length?rows.map(r=><tr key={r.id}><td>{r.date}</td><td><span className={`badge ${r.status==="Dibatalkan"?"danger":r.direction==="in"?"success":"danger"}`}>{r.status==="Dibatalkan"?"DIBATALKAN":r.direction==="in"?"MASUK":"KELUAR"}</span></td><td style={{whiteSpace:"pre-line"}}>{r.note}</td><td>{money(r.amount)}</td>{canWrite&&<td className="table-actions"><button className="btn small outline" disabled={r.status==="Dibatalkan"} onClick={()=>setEditing(r)}><Icon name="edit" size={14}/></button><button className="btn small outline danger-outline" disabled={r.status==="Dibatalkan"} onClick={()=>voidTx(r)}><Icon name="trash" size={14}/></button></td>}</tr>):<tr><td colSpan={canWrite?5:4} className="empty">Belum ada input kas.</td></tr>}</tbody></table></div></section>
    </div>
    {editing && <EditTransactionModal transaction={editing} students={[]} types={[]} onClose={()=>setEditing(null)} onSave={save}/>}
  </div>;
}
function SchoolPage({ settings, setSettings, types, setTypes, notify }: any) {
  const [local, setLocal] = useState(settings);
  const [logoName, setLogoName] = useState("");
  function saveSettings(e:FormEvent){e.preventDefault();setSettings(local);notify("Identitas pesantren berhasil disimpan.");}
  function updateType(id:string,key:"name"|"amount",value:string){setTypes((p:PaymentType[])=>p.map(t=>t.id===id?{...t,[key]:key==="amount"?Number(value):value}:t));}
  function addType(){setTypes((p:PaymentType[])=>[...p,{id:`type-${Date.now()}`,name:"Pembayaran Baru",amount:0,active:true}]);}
  function uploadLogo(file?: File){
    if(!file) return;
    if(file.size > 1024 * 1024 * 2){ notify("Logo maksimal 2 MB."); return; }
    const reader = new FileReader();
    reader.onload = () => { setLocal((x:Settings)=>({...x,logoUrl:String(reader.result)})); setLogoName(file.name); };
    reader.readAsDataURL(file);
  }
  return <div><PageTitle title="Data Pesantren & Patokan Pembayaran" subtitle="Khusus Admin Super: identitas, logo dan nominal resmi pondok"/><div className="settings-grid"><section className="card"><div className="card-head"><h3>Identitas Pesantren</h3><span className="badge success">ADMIN SUPER</span></div><form onSubmit={saveSettings} className="form-grid">
    <label>Nama Pesantren<input value={local.schoolName} onChange={e=>setLocal({...local,schoolName:e.target.value})}/></label>
    <label>Nama Singkat<input value={local.shortName} onChange={e=>setLocal({...local,shortName:e.target.value})}/></label>
    <div className="logo-upload"><span>Logo Pesantren</span><div className="logo-upload-row"><LogoMark settings={local} className="settings-logo"/><div><label className="upload-btn"><Icon name="upload"/> Pilih Logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={e=>uploadLogo(e.target.files?.[0])}/></label><small>{logoName || "PNG, JPG, WEBP atau SVG · maks. 2 MB"}</small></div></div></div>
    <label>Inisial Logo (fallback)<input value={local.logoText} onChange={e=>setLocal({...local,logoText:e.target.value})}/></label>
    <label>Tagline<input value={local.tagline} onChange={e=>setLocal({...local,tagline:e.target.value})}/></label>
    <label>Alamat<input value={local.address} onChange={e=>setLocal({...local,address:e.target.value})}/></label>
    <label>Nomor Telepon<input value={local.phone} onChange={e=>setLocal({...local,phone:e.target.value})}/></label>
    <label>Tanggal Jatuh Tempo<input type="number" min="1" max="31" value={local.dueDay} onChange={e=>setLocal({...local,dueDay:Number(e.target.value)})}/></label>
    <button className="btn primary">Simpan Pengaturan</button></form></section><section className="card"><div className="card-head"><div><h3>Patokan Pembayaran</h3><small>Hanya Admin Super yang dapat mengubah nominal</small></div><button className="btn primary small" onClick={addType}><Icon name="plus"/> Tambah</button></div><div className="payment-settings">{types.map((t:PaymentType)=><div className="payment-setting" key={t.id}><div className="payment-name"><input value={t.name} onChange={e=>updateType(t.id,"name",e.target.value)}/><label className="switch"><input type="checkbox" checked={t.active} onChange={e=>setTypes((p:PaymentType[])=>p.map(x=>x.id===t.id?{...x,active:e.target.checked}:x))}/><span/></label></div><div className="money-input"><span>Rp</span><input type="number" value={t.amount} onChange={e=>updateType(t.id,"amount",e.target.value)}/></div></div>)}</div></section></div></div>;
}

function BackupPage({ students, types, transactions, settings, setStudents, setTypes, setTransactions, setSettings, notify }: any) {
  function exportBackup() {
    // Akun login TIDAK ikut di-backup di sini dengan sengaja: sekarang akun
    // dikelola oleh Supabase Auth (bukan file lokal), jadi tidak bisa dan
    // tidak perlu ikut diekspor/dipulihkan lewat file JSON.
    const data = { version: "7.2", exportedAt: new Date().toISOString(), students, types, transactions, settings };
    const blob = new Blob([JSON.stringify(data, null, 2)], {type:"application/json"});
    const url = URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download=`backup-spp-${dateId()}.json`; a.click(); URL.revokeObjectURL(url);
    notify("Backup data berhasil dibuat.");
  }
  function importBackup(file?: File) {
    if(!file) return;
    if(file.size > 5*1024*1024){ notify("File backup maksimal 5 MB."); return; }
    const reader = new FileReader(); reader.onload=()=>{ try { const d=JSON.parse(String(reader.result)); if(!d.students||!d.transactions||!d.settings) throw new Error(); setStudents(d.students); setTypes(d.types||defaultTypes); setTransactions(d.transactions); setSettings(d.settings); notify("Backup berhasil dipulihkan."); } catch { notify("File backup tidak valid."); } }; reader.readAsText(file);
  }
  function resetOperationalData(){
    if(!window.confirm("Mulai dari nol? Semua data santri, transaksi dan jenis pembayaran akan dikosongkan. Identitas pesantren dan akun login tetap dipertahankan.")) return;
    setStudents([]); setTransactions([]); setTypes([{id:"spp",name:"SPP",amount:0,active:true}]);
    notify("Data operasional sudah dikosongkan. Aplikasi siap diisi dari nol.");
  }
  return <div><PageTitle title="Backup & Keamanan" subtitle="Kelola backup dan siapkan aplikasi untuk operasional pondok"/><div className="settings-grid"><section className="card"><div className="card-head"><div><h3>Backup Data</h3><small>Disarankan dilakukan secara berkala.</small></div><span className="badge success">AMAN</span></div><p className="muted" style={{lineHeight:1.7}}>Backup menyimpan data santri, transaksi, patokan pembayaran, pengguna dan identitas pesantren ke satu file JSON.</p><button className="btn primary big" onClick={exportBackup}><Icon name="download"/> Download Backup</button></section><section className="card"><div className="card-head"><div><h3>Restore Data</h3><small>Gunakan file backup dari aplikasi ini.</small></div></div><label className="upload-btn"><Icon name="upload"/> Pilih File Backup<input type="file" accept="application/json,.json" onChange={e=>importBackup(e.target.files?.[0])}/></label><p className="muted" style={{lineHeight:1.7,marginTop:12}}>Restore akan mengganti data lokal saat ini. Pastikan membuat backup terbaru sebelum melanjutkan.</p></section></div><section className="card reset-card"><div><h3>Mulai dari Nol</h3><p className="muted">Hapus seluruh data santri, transaksi dan patokan pembayaran contoh. Nama/logo pesantren dan akun pengguna tidak ikut terhapus.</p></div><button className="btn outline danger-outline" onClick={resetOperationalData}>Bersihkan Data Operasional</button></section><div className="card" style={{marginTop:14}}><div className="card-head"><h3>Catatan Keamanan</h3></div><div className="access-cards"><div><b>Data cloud</b><span>Data tersimpan di Supabase, otomatis tersinkron di semua perangkat yang login.</span></div><div><b>Backup rutin</b><span>Tetap disarankan download backup berkala sebagai cadangan tambahan, dan jangan membagikan filenya sembarangan.</span></div><div><b>Akun pengguna</b><span>Dikelola lewat Supabase Auth, atur di halaman Pengguna & Akses atau dashboard Supabase.</span></div></div></div></div>;
}

function UsersPage({ profiles, updateProfileRole, session, notify }: any) {
  const roleLabel = (r: Role) => r === "superadmin" ? "ADMIN SUPER" : r === "bendahara" ? "BENDAHARA" : "PENGURUS";
  function changeRole(p: Profile, role: Role) {
    if (p.id === session.id && role !== "superadmin") {
      if (!window.confirm("Anda akan menurunkan hak akses akun Anda sendiri dan bisa langsung kehilangan akses ke halaman ini. Lanjutkan?")) return;
    }
    updateProfileRole(p.id, role);
  }
  return <div><PageTitle title="Pengguna & Akses" subtitle="Admin Super mengatur kewenangan tiap akun"/>
    <div className="card"><table className="status-table"><thead><tr><th>NAMA</th><th>EMAIL</th><th>HAK AKSES</th></tr></thead><tbody>{profiles.map((p:Profile)=><tr key={p.id}><td><b>{p.name}</b></td><td>{p.email || "-"}</td><td><select value={p.role} onChange={e=>changeRole(p, e.target.value as Role)}><option value="superadmin">Admin Super</option><option value="bendahara">Bendahara</option><option value="pengurus">Pengurus</option></select> <span className={`role-badge ${p.role}`}>{roleLabel(p.role)}</span></td></tr>)}</tbody></table></div>
    <div className="card" style={{marginTop:14}}><div className="card-head"><h3>Tambah Akun & Ganti Password</h3></div><p className="muted" style={{lineHeight:1.7}}>Menambah akun baru dan mengganti password akun ORANG LAIN (misalnya karena lupa password) tidak dilakukan dari halaman ini, melainkan lewat dashboard Supabase &rarr; menu <b>Authentication &rarr; Users</b>. Ini disengaja: cara ini yang paling aman, karena aplikasi tidak pernah menyimpan atau melihat password siapa pun. Setiap pengguna bisa mengganti password miliknya sendiri lewat ikon profil di pojok kanan atas.</p></div>
    <div className="access-cards"><div><b>Admin Super</b><span>Semua akses, termasuk patokan pembayaran, identitas, pengguna.</span></div><div><b>Bendahara</b><span>Input pembayaran, kas, konfirmasi, transaksi dan laporan.</span></div><div><b>Pengurus</b><span>Monitoring, rekap dan daftar santri yang belum bayar.</span></div></div></div>;
}

function PasswordModal({ onClose, onSave }: { onClose:()=>void; onSave:(p:string)=>void }) {
  const [a,setA]=useState(""); const [b,setB]=useState(""); const [err,setErr]=useState("");
  return <Modal title="Ganti Password" onClose={onClose}><div className="form-grid"><label>Password Baru<input type="password" value={a} onChange={e=>setA(e.target.value)} /></label><label>Ulangi Password<input type="password" value={b} onChange={e=>setB(e.target.value)} /></label>{err&&<div className="error-box">{err}</div>}<div className="modal-actions"><button className="btn outline" onClick={onClose}>Batal</button><button className="btn primary" onClick={()=>{if(a.length<6)return setErr("Minimal 6 karakter.");if(a!==b)return setErr("Password tidak sama.");onSave(a);}}>Simpan Password</button></div></div></Modal>;
}

function Modal({ title, children, onClose }: { title:string; children:ReactNode; onClose:()=>void }) {
  return <div className="modal-backdrop"><div className="modal"><div className="modal-head"><h3>{title}</h3><button onClick={onClose}>×</button></div>{children}</div></div>;
}

export default App;
