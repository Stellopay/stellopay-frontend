"use client";

import {
  AccountSummaryIcon,
  DashBoardIcon,
  HelpCircleIcon,
  ReportIcon,
  SettinIcon,
  TransactionIcon,
} from "@/public/svg/svg";
import { Users, Wallet } from "lucide-react";
import { HandCoins, Users } from "lucide-react";
import { Bell } from "lucide-react";
import { motion } from "framer-motion";
import { ClipboardCheck, Scale } from "lucide-react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import useSidebar from "@/context/sidebar-context";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useTheme } from "@/context/theme-context";
import { useDirtyGuard } from "@/context/dirty-guard-context";
import { transition } from "@/lib/motion";
import {
  isLinkActive,
  shouldExpandSidebar,
  getActiveLinkLayoutId,
} from "@/utils/navigationUtils";

export type NavItem = {
  link: string;
  icon: (color: string) => ReactNode;
  route: string;
};

export const NAV_LINKS: NavItem[] = [
  {
    link: "Dashboard",
    icon: (color: string) => <DashBoardIcon color={color} />,
    route: "/dashboard",
  },
  {
    link: "Account Summary",
    icon: (color: string) => <AccountSummaryIcon color={color} />,
    route: "/account-summary",
  },
  {
    link: "Transactions",
    icon: (color: string) => <TransactionIcon color={color} />,
    route: "/transactions",
  },
  {
    link: "Disputes",
    icon: (color: string) => <Scale color={color} size={20} />,
    route: "/disputes",
    link: "Payroll",
    icon: (color: string) => (
      <Wallet className="h-5 w-5" style={{ color }} aria-hidden="true" />
    ),
    route: "/payroll",
    link: "Claims",
    icon: (color: string) => <HandCoins className="h-5 w-5" style={{ color }} />,
    route: "/claims",
  },
  {
    link: "Help/Support",
    icon: (color: string) => <HelpCircleIcon color={color} />,
    route: "/help/support",
  },
  {
    link: "Settings",
    icon: (color: string) => <SettinIcon color={color} />,
    route: "/settings/preferences",
  },
];

type CollapsedNavLinkProps = {
  item: NavItem;
  iconColor: string;
  isActive: boolean;
  reducedMotion: boolean;
};

/**
 * A collapsed sidebar link with a keyboard- and pointer-accessible label.
 *
 * The link remains the interactive element so the navigation semantics and
 * tab order do not change. The local Popover primitive supplies the visual
 * label on hover and focus; the link's aria-label makes the icon-only state
 * understandable even when a tooltip is unavailable.
 */
function CollapsedNavLink({
  item,
  iconColor,
  isActive,
  reducedMotion,
}: CollapsedNavLinkProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const { isDirty, confirmNavigation } = useDirtyGuard();

  const handleNavigation = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      isDirty &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !confirmNavigation()
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const tooltipId = useId();
  const isTooltipOpen = isHovered || isFocused;

  return (
    <li className="relative flex w-full justify-center">
      <Popover
        open={isTooltipOpen}
        onOpenChange={(open) => {
          // Radix can request a close after an outside interaction or Escape.
          // Clear both sources so the controlled state does not immediately
          // reopen the label while the trigger is still mounted.
          if (!open) {
            setIsHovered(false);
            setIsFocused(false);
          }
        }}
      >
        <PopoverTrigger asChild>
          <Link
            href={item.route}
            aria-label={item.link}
            aria-current={isActive ? "page" : undefined}
            aria-describedby={isTooltipOpen ? tooltipId : undefined}
            aria-controls={isTooltipOpen ? tooltipId : undefined}
            aria-haspopup={undefined}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            onClickCapture={handleNavigation}
            className={`cursor-pointer my-1.5 p-3 relative rounded-xl flex items-center justify-center transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
              isActive
                ? ""
                : "hover:bg-zinc-100 dark:hover:bg-zinc-800/50 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <span className="relative z-20 flex items-center justify-center">
              {item.icon(iconColor)}
            </span>

            {item.link.toLowerCase() === "transactions" && !isActive && (
              <div
                aria-hidden="true"
                className="bg-[#EB6945] w-2 h-2 rounded-full -top-1 -right-1 absolute z-20 border border-white dark:border-[#101010]"
              />
            )}

            {isActive &&
              (reducedMotion ? (
                <div
                  aria-hidden="true"
                  className="absolute left-0 top-0 w-8 h-8 self-center bg-zinc-900 dark:bg-white rounded-xl z-10 shadow-sm"
                  style={{ left: "50%", transform: "translateX(-50%)" }}
                />
              ) : (
                <motion.div
                  aria-hidden="true"
                  className="absolute left-0 top-0 w-8 h-8 self-center bg-zinc-900 dark:bg-white rounded-xl z-10 shadow-sm"
                  style={{ left: "50%", transform: "translateX(-50%)" }}
                  layoutId="activeLink-collapsed"
                  transition={{
                    type: "spring",
                    bounce: 0.2,
                    duration: 0.6,
                  }}
                />
              ))}
          </Link>
        </PopoverTrigger>

        <PopoverContent
          id={tooltipId}
          role="tooltip"
          side="right"
          align="center"
          sideOffset={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="w-auto max-w-[calc(100vw-1rem)] break-words border-border bg-popover px-3 py-1.5 text-sm font-medium text-popover-foreground shadow-xl"
        >
          {item.link}
        </PopoverContent>
      </Popover>
    </li>
  );
}

export const NavLink = () => {
  const pathname = usePathname() || "/";
  const { theme } = useTheme();
  const { isSidebarOpen, isMobile } = useSidebar();
  const reducedMotion = useReducedMotion();

  const isExpanded = shouldExpandSidebar(isMobile, isSidebarOpen);

  const { isDirty, confirmNavigation } = useDirtyGuard();

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty) return;
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const handleNavigation = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      isDirty &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !confirmNavigation()
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const links: NavItem[] = [
    {
      link: "Dashboard",
      icon: (color: string) => <DashBoardIcon color={color} />,
      route: "/dashboard",
    },
    {
      link: "Account Summary",
      icon: (color: string) => <AccountSummaryIcon color={color} />,
      route: "/account-summary",
    },
    {
      link: "Transactions",
      icon: (color: string) => <TransactionIcon color={color} />,
      route: "/transactions",
    },
    {
      link: "Payroll",
      icon: (color: string) => (
        <Wallet className="h-5 w-5" style={{ color }} aria-hidden="true" />
      ),
      route: "/payroll",
      link: "Claims",
      icon: (color: string) => <HandCoins className="h-5 w-5" style={{ color }} />,
      route: "/claims",
    },
    {
      link: "Recipients",
      icon: (color: string) => <Users className="h-5 w-5" style={{ color }} />,
      route: "/recipients",
    },
    {
      link: "Notifications",
      icon: (color: string) => (
        <Bell color={color} size={20} strokeWidth={1.75} aria-hidden="true" />
      ),
      route: "/notifications",
    },
    {
      link: "Approvals",
      icon: (color: string) => <ClipboardCheck color={color} size={20} />,
      route: "/approvals",
    },
    {
      link: "Requests",
      icon: (color: string) => (
        <svg
          width={20}
          height={20}
          viewBox="0 0 20 20"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M10 2.5C8.01088 2.5 6.10322 3.29018 4.6967 4.6967C3.29018 6.10322 2.5 8.01088 2.5 10C2.5 11.9891 3.29018 13.8968 4.6967 15.3033C6.10322 16.7098 8.01088 17.5 10 17.5C11.9891 17.5 13.8968 16.7098 15.3033 15.3033C16.7098 13.8968 17.5 11.9891 17.5 10C17.5 8.01088 16.7098 6.10322 15.3033 4.6967C13.8968 3.29018 11.9891 2.5 10 2.5Z"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M10 6.66667V10L12.5 11.6667"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ),
      route: "/requests",
    },
    {
      link: "Reports",
      icon: (color: string) => <ReportIcon color={color} />,
      route: "/reports",
    },
    {
      link: "Help/Support",
      icon: (color: string) => <HelpCircleIcon color={color} />,
      route: "/help/support",
    },
    {
      link: "Settings",
      icon: (color: string) => <SettinIcon color={color} />,
      route: "/settings/preferences",
    },
  ];

  const transactionNotification = 10;

  return (
    <nav className="w-full">
      <ul className="space-y-1 flex items-center flex-col w-full px-2">
        {links.map((link) => {
          const isActive = isLinkActive(link.route, pathname);

          let iconColor = "";
          if (isActive) {
            iconColor = theme === "dark" ? "#0D0D0D" : "#FFFFFF";
          } else {
            iconColor = theme === "dark" ? "#E5E5E5" : "#71717A";
          }

          if (isExpanded) {
            return (
              <li key={link.route} className="w-full">
                <Link
                  href={link.route}
                  aria-current={isActive ? "page" : undefined}
                  onClickCapture={handleNavigation}
                  className={`cursor-pointer py-3.5 px-4 w-full relative rounded-xl flex justify-between items-center transition-all duration-200 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
                    isActive
                      ? "text-white dark:text-[#0D0D0D]"
                      : "text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/50 hover:text-zinc-900 dark:hover:text-white"
                  }`}
                >
                  <div className="flex gap-3 items-center relative z-20">
                    <div className="flex items-center justify-center transition-colors">
                      {link.icon(iconColor)}
                    </div>
                    <span className="font-medium text-sm">{link.link}</span>
                  </div>

                  {link.link.toLowerCase() === "transactions" && (
                    <div
                      className={`px-2 py-0.5 rounded-full relative z-20 transition-colors ${
                        isActive
                          ? "bg-zinc-800 dark:bg-zinc-100 text-white dark:text-zinc-900"
                          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 group-hover:bg-zinc-200 dark:group-hover:bg-zinc-700"
                      }`}
                    >
                      <p className="text-[10px] font-bold">
                        {transactionNotification}
                      </p>
                    </div>
                  )}

                  {isActive &&
                    (reducedMotion ? (
                      <div className="absolute left-0 top-0 w-full h-full bg-zinc-900 dark:bg-white rounded-xl z-10 shadow-sm" />
                    ) : (
                      <motion.div
                        className="absolute left-0 top-0 w-full h-full bg-zinc-900 dark:bg-white rounded-xl z-10 shadow-sm"
                        layoutId={getActiveLinkLayoutId(
                          isMobile,
                          isExpanded,
                        )}
                        transition={transition.spring}
                      />
                    ))}
                </Link>
              </li>
            );
          }

          return (
            <CollapsedNavLink
              key={link.route}
              item={link}
              iconColor={iconColor}
              isActive={isActive}
              reducedMotion={reducedMotion}
            />
          );
        })}
      </ul>
    </nav>
  );
};
