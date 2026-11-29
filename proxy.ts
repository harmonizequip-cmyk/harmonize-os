import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request: { headers: request.headers } });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
        set(name: string, value: string, options: CookieOptions) {
          request.cookies.set({ name, value, ...options });
          response = NextResponse.next({ request: { headers: request.headers } });
          response.cookies.set({ name, value, ...options });
        },
        remove(name: string, options: CookieOptions) {
          request.cookies.set({ name, value: "", ...options });
          response = NextResponse.next({ request: { headers: request.headers } });
          response.cookies.set({ name, value: "", ...options });
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthRoute = request.nextUrl.pathname.startsWith("/login");
  // Formulário que a cliente preenche sozinha pelo link (token): abre sem login.
  if (request.nextUrl.pathname.startsWith("/cadastro/")) return response;
  // Link do e-mail "Esqueci minha senha": abre sem login.
  if (request.nextUrl.pathname.startsWith("/redefinir-senha")) return response;
  // Link de indicação da cliente (programa de indicação): página pública.
  if (request.nextUrl.pathname.startsWith("/indicacao/")) return response;
  // Triagem e termo que o paciente responde e assina pelo link do WhatsApp: página pública.
  if (request.nextUrl.pathname.startsWith("/triagem/")) return response;

  if (!user && !isAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (user && isAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  // manifest, service worker e ícones precisam abrir sem login (o navegador busca
  // sem os cookies da sessão para instalar o app e para receber avisos).
  // As logos (harmonize-logo-*) e o aparelho do tema HIPRO (hipro/) aparecem na
  // tela de login, antes de entrar.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|sem-internet.html|icone-|harmonize-logo-|hipro/).*)"],
};
