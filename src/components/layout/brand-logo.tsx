import Image from "next/image";
import { cn } from "@/lib/utils";

export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center", className)}>
      <Image
        src="/eon-digital/logo.svg"
        alt="EON Digital"
        width={221}
        height={51}
        unoptimized
        loading="eager"
        className="h-auto w-full dark:hidden"
      />
      <Image
        src="/eon-digital/logo-white.svg"
        alt="EON Digital"
        width={221}
        height={51}
        unoptimized
        loading="eager"
        className="hidden h-auto w-full dark:block"
      />
    </span>
  );
}
