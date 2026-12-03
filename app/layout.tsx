import type {
  Metadata,
} from "next";
import "./globals.css";
import { PropertySwitchProvider } from "@/src/components/PropertySwitchDialog";
import NetposAccessGuard from "@/src/components/NetposAccessGuard";

export const metadata: Metadata = {
  title: "Netpos Hospitality",
  description:
    "Netpos Hospitality Property Management System",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <NetposAccessGuard>
          <PropertySwitchProvider>{children}</PropertySwitchProvider>
        </NetposAccessGuard>
      </body>
    </html>
  );
}
