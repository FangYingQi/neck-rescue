import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "救救脖子 · 头前伸坐姿监督",
  description: "使用设备摄像头在本地追踪头部、肩膀与身体参考点，帮助你减少头前伸。",
  openGraph: {
    title: "救救脖子 · 头前伸坐姿监督",
    description: "坐直一点，肩颈轻松一点。摄像头画面只在你的设备上处理。",
    images: [{ url: "/og.png", width: 1674, height: 941, alt: "救救脖子坐姿监督" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "救救脖子 · 头前伸坐姿监督",
    description: "坐直一点，肩颈轻松一点。",
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
