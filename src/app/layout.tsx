import Script from "next/script";
import type { Metadata } from "next"
import "./globals.css"
import Navbar from "@/components/Navbar"
import Footer from "@/components/Footer"
import Analytics from "@/components/Analytics"
import { getStats, SITE_URL } from "@/lib/directory-server"

export async function generateMetadata(): Promise<Metadata> {
  const stats = getStats()
  const count = stats.totalSpaces.toLocaleString()
  return {
    title: "Huddle — Find Coworking Spaces Near You",
    description: `Browse ${count} coworking spaces across ${stats.totalCities} US cities. Request tours and compare amenities. No account needed.`,
    keywords: ["coworking", "coworking space", "shared office", "workspace", "remote work", "office rental"],
    metadataBase: new URL(SITE_URL),
    openGraph: {
      title: "Huddle — Find Coworking Spaces Near You",
      description: `Browse ${count} coworking spaces across ${stats.totalCities} US cities. Request tours.`,
      type: "website",
      url: SITE_URL,
    },
  }
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className="scroll-smooth">
      <body className="min-h-screen flex flex-col antialiased">
        <Navbar />
        <main className="flex-1">{children}</main>
        <Footer />
        <Analytics />
              <script defer src="https://diamitani-ops.vercel.app/beacon.js" data-site="huddleco"></script>
      <Script src="https://www.googletagmanager.com/gtag/js?id=G-QF2KE5PMNX" strategy="afterInteractive" />
        <Script id="ga4" strategy="afterInteractive">{`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-QF2KE5PMNX');`}</Script>
      </body>
    </html>
  )
}
