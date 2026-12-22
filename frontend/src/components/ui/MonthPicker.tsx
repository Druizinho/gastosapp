import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

export interface MonthPickerProps {
  /** Month formatted as "YYYY-MM" */
  value: string;
  /** Callback when month value changes (receives "YYYY-MM") */
  onChange: (value: string) => void;
  /** Minimum selectable month "YYYY-MM" */
  min?: string;
  /** Maximum selectable month "YYYY-MM" */
  max?: string;
  /** Disabled state */
  disabled?: boolean;
  /** Optional custom formatter for displaying the month text */
  formatLabel?: (value: string) => string;
  /** Accessible label for screen readers */
  ariaLabel?: string;
  /** Additional CSS class */
  className?: string;
  /** Additional inline styles for outer container */
  style?: React.CSSProperties;
  /** Visual variant: 'default' button or 'subtle' pill for headers/subtitles */
  variant?: 'default' | 'subtle';
  /** Format of the month text ('short' e.g. "Nov 2026", or 'full' e.g. "Noviembre 2026") */
  monthFormat?: 'short' | 'full';
}

interface ParsedYearMonth {
  year: number;
  month: number;
}

interface PopoverPosition {
  left: number;
  top: number;
  openAbove: boolean;
}

const SHORT_MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const FULL_MONTHS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const parseYearMonth = (val?: string): ParsedYearMonth | null => {
  if (!val) return null;
  const match = /^(\d{4})-(\d{2})$/.exec(val.trim());
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  if (month < 1 || month > 12) return null;
  return { year, month };
};

const formatYearMonth = (year: number, month: number): string => {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
};

const getCurrentLocalYearMonth = (): string => {
  const now = new Date();
  return formatYearMonth(now.getFullYear(), now.getMonth() + 1);
};

const isYearMonthDisabled = (ym: string, min?: string, max?: string): boolean => {
  const minVal = parseYearMonth(min) ? min!.trim() : '';
  const maxVal = parseYearMonth(max) ? max!.trim() : '';
  if (minVal && ym < minVal) return true;
  if (maxVal && ym > maxVal) return true;
  return false;
};

const formatShortMonth = (val: string): string => {
  if (!val) return '';
  const parts = val.split('-');
  if (parts.length < 2) return val;
  const [year, monthStr] = parts;
  const monthIdx = parseInt(monthStr, 10) - 1;
  const name = SHORT_MONTHS[monthIdx] || monthStr;
  return `${name} ${year}`;
};

const formatFullMonth = (val: string): string => {
  if (!val) return '';
  const parts = val.split('-');
  if (parts.length < 2) return val;
  const [year, monthStr] = parts;
  const monthIdx = parseInt(monthStr, 10) - 1;
  const name = FULL_MONTHS[monthIdx] || monthStr;
  return `${name} ${year}`;
};

const computePopoverPosition = (el: HTMLElement | null): PopoverPosition => {
  if (!el || typeof window === 'undefined') {
    return { left: 12, top: 64, openAbove: false };
  }

  const rect = el.getBoundingClientRect();
  const margin = 12;
  const gap = 8;
  const estimatedWidth = Math.min(264, Math.max(200, window.innerWidth - margin * 2));
  const estimatedHeight = 296;

  let viewportLeft = rect.left;
  if (viewportLeft + estimatedWidth > window.innerWidth - margin) {
    viewportLeft = rect.right - estimatedWidth;
  }
  const maxViewportLeft = Math.max(margin, window.innerWidth - margin - estimatedWidth);
  viewportLeft = Math.min(Math.max(margin, viewportLeft), maxViewportLeft);

  const spaceBelow = window.innerHeight - rect.bottom;
  const openAbove = spaceBelow < estimatedHeight && rect.top > spaceBelow;
  const top = openAbove
    ? Math.max(margin, rect.top - estimatedHeight - gap)
    : Math.min(Math.max(margin, rect.bottom + gap), Math.max(margin, window.innerHeight - estimatedHeight - margin));

  return {
    left: Math.round(viewportLeft),
    top: Math.round(top),
    openAbove,
  };
};

export const MonthPicker: React.FC<MonthPickerProps> = ({
  value,
  onChange,
  min,
  max,
  disabled = false,
  formatLabel,
  ariaLabel = 'Seleccionar mes',
  className = '',
  style,
  variant = 'default',
  monthFormat,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [viewYear, setViewYear] = useState<number>(() => {
    return parseYearMonth(value)?.year ?? new Date().getFullYear();
  });
  const [popoverPos, setPopoverPos] = useState<PopoverPosition>({ left: 12, top: 64, openAbove: false });

  const currentYearMonth = getCurrentLocalYearMonth();
  const minParsed = useMemo(() => parseYearMonth(min), [min]);
  const maxParsed = useMemo(() => parseYearMonth(max), [max]);
  const canGoPrevYear = !minParsed || viewYear > minParsed.year;
  const canGoNextYear = !maxParsed || viewYear < maxParsed.year;
  const isCurrentMonthDisabled = isYearMonthDisabled(currentYearMonth, min, max);
  const showPopover = isOpen && !disabled;

  const displayLabel = useMemo(() => {
    if (formatLabel) return formatLabel(value);
    if (monthFormat === 'full' || (variant === 'subtle' && monthFormat !== 'short')) {
      return formatFullMonth(value);
    }
    return formatShortMonth(value);
  }, [value, formatLabel, monthFormat, variant]);

  useEffect(() => {
    if (!showPopover) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    const handleReposition = () => {
      setPopoverPos(computePopoverPosition(triggerRef.current));
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [showPopover]);

  const handleToggle = () => {
    if (disabled) return;
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    const parsed = parseYearMonth(value);
    setViewYear(parsed?.year ?? new Date().getFullYear());
    setPopoverPos(computePopoverPosition(triggerRef.current));
    setIsOpen(true);
  };

  const handleSelectMonth = (ym: string) => {
    onChange(ym);
    setIsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const triggerClass =
    variant === 'subtle'
      ? 'month-picker-trigger month-picker-trigger--subtle'
      : 'month-picker-trigger month-picker-trigger--default';

  return (
    <div
      ref={containerRef}
      className={className}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        flexShrink: 0,
        ...style,
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        aria-haspopup="dialog"
        aria-expanded={showPopover}
        aria-label={`${ariaLabel}, actual: ${displayLabel}`}
        title={`${ariaLabel} (${displayLabel})`}
        className={triggerClass}
      >
        <Calendar
          size={variant === 'subtle' ? 13 : 16}
          color="var(--text-secondary, #6B7280)"
          aria-hidden="true"
          style={{ flexShrink: 0, pointerEvents: 'none' }}
        />
        <span style={{ pointerEvents: 'none' }}>{displayLabel}</span>
        {variant === 'subtle' && (
          <ChevronDown
            size={13}
            color="var(--text-tertiary, #9CA3AF)"
            aria-hidden="true"
            style={{
              flexShrink: 0,
              pointerEvents: 'none',
              marginLeft: '-1px',
              transform: showPopover ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 150ms ease-out',
            }}
          />
        )}
      </button>

      {showPopover && typeof document !== 'undefined' && createPortal(
        <>
          <div
            className="month-picker-backdrop"
            aria-hidden="true"
            onClick={() => setIsOpen(false)}
          />
          <div
            ref={popoverRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            className="month-picker-popover"
            style={{
              position: 'fixed',
              left: `${popoverPos.left}px`,
              top: `${popoverPos.top}px`,
            }}
          >
            <div className="month-picker-header">
              <button
                type="button"
                className="month-picker-nav-btn"
                disabled={!canGoPrevYear}
                onClick={() => setViewYear((y) => y - 1)}
                aria-label="Año anterior"
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </button>

              <span className="month-picker-year" aria-live="polite">
                {viewYear}
              </span>

              <button
                type="button"
                className="month-picker-nav-btn"
                disabled={!canGoNextYear}
                onClick={() => setViewYear((y) => y + 1)}
                aria-label="Año siguiente"
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="month-picker-grid">
              {SHORT_MONTHS.map((label, idx) => {
                const ym = formatYearMonth(viewYear, idx + 1);
                const isSelected = value === ym;
                const isCurrent = currentYearMonth === ym;
                const isDisabled = isYearMonthDisabled(ym, min, max);
                const cellClasses = [
                  'month-picker-month-btn',
                  isCurrent ? 'month-picker-month-btn--current' : '',
                  isSelected ? 'month-picker-month-btn--selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <button
                    key={ym}
                    type="button"
                    disabled={isDisabled}
                    aria-label={`${FULL_MONTHS[idx]} ${viewYear}`}
                    aria-pressed={isSelected}
                    aria-current={isCurrent ? 'date' : undefined}
                    onClick={() => handleSelectMonth(ym)}
                    className={cellClasses}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="month-picker-footer">
              <button
                type="button"
                className="month-picker-today-btn"
                disabled={isCurrentMonthDisabled}
                onClick={() => handleSelectMonth(currentYearMonth)}
              >
                Mes actual
              </button>
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
};
