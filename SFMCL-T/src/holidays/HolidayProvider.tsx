import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { holidayGreetings, holidayOn, nextMidnightDelay } from "./calendar";
import type { Holiday } from "./types";
import { useWindowVisible } from "../windowActivity";

const HolidayContext = createContext<Holiday | null>(null);

export function HolidayProvider({
  children,
  date,
}: {
  children: ReactNode;
  date?: Date;
}) {
  const [current, setCurrent] = useState(() => holidayOn(new Date()));
  const visible = useWindowVisible();
  useEffect(() => {
    if (date || !visible) return;
    let timer = 0;
    const refresh = () => {
      const now = new Date();
      setCurrent(holidayOn(now));
      window.clearTimeout(timer);
      // Also catch changes to the system clock or timezone.
      timer = window.setTimeout(
        refresh,
        Math.min(60_000, nextMidnightDelay(now)),
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [date, visible]);
  return (
    <HolidayContext.Provider value={date ? holidayOn(date) : current}>
      {children}
    </HolidayContext.Provider>
  );
}

export function useHoliday() {
  return useContext(HolidayContext);
}
export function useHolidayGreeting() {
  const holiday = useHoliday();
  return holiday ? holidayGreetings[holiday] : "你好";
}
