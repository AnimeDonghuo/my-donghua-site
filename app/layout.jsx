import "./globals.css";
import Navbar from "@/components/Navbar";

export const metadata = {
  title: "My Donghua — Original Animated Series",
  description: "Watch original 2D and 3D animated series online.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <Navbar />
        <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
        <footer className="mt-12 border-t border-zinc-800 py-6 text-center text-xs text-zinc-500">
          © {new Date().getFullYear()} My Donghua Studio. All videos are original works.
        </footer>
      </body>
    </html>
  );
}
