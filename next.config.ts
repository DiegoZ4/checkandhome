import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Portada pública (checkandhome.com): la plantilla estática de public/landing.
  // El sistema se usa desde la URL de acceso privada (LOGIN_PATH en src/lib/access.ts).
  async rewrites() {
    return [{ source: "/", destination: "/landing/index.html" }];
  },
};

export default nextConfig;
