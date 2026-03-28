import "dotenv/config";
import { createSupabaseClient } from "./supabase.js";

function hello() {
  console.log("Hello, world!");
}

hello();

if (!process.env.SUPABASE_ANON_KEY?.trim()) {
  console.log(
    "\nSupabase URL은 설정됨:",
    process.env.SUPABASE_URL || "(없음)"
  );
  console.log(
    ".env 파일에 SUPABASE_ANON_KEY를 넣으세요. (Supabase 대시보드 → Project Settings → API → anon public)"
  );
  process.exit(0);
}

const supabase = createSupabaseClient();
const { data, error } = await supabase.auth.getSession();

if (error) {
  console.error("Supabase:", error.message);
  process.exit(1);
}

console.log("Supabase 연결됨:", process.env.SUPABASE_URL);
console.log("세션:", data.session ? "로그인됨" : "비로그인 (정상)");
