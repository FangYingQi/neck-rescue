import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "正坐 · 头前伸坐姿监督",
  description: "使用设备摄像头在本地实时识别头前伸姿态，帮助你保持自然、轻松的坐姿。",
  openGraph: {
    title: "正坐 · 头前伸坐姿监督",
    description: "坐直一点，肩颈轻松一点。摄像头画面只在你的设备上处理。",
    images: [{ url: "/og.png", width: 1674, height: 941, alt: "正坐坐姿监督" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "正坐 · 头前伸坐姿监督",
    description: "坐直一点，肩颈轻松一点。",
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
