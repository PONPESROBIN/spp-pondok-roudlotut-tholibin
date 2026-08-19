import { createClient } from "@supabase/supabase-js";

// Project URL dan "anon/publishable" key ini MEMANG dirancang untuk
// tertanam di kode aplikasi seperti ini — bukan rahasia. Keamanan data
// sesungguhnya ditegakkan oleh aturan Row Level Security (RLS) di sisi
// server Supabase (lihat schema.sql), bukan oleh key ini.
const supabaseUrl = "https://uqhsysczkigxclgllizb.supabase.co";
const supabaseAnonKey = "sb_publishable_L1oVbdfXlMctbgCrUPWDfQ_toviLsUe";

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
