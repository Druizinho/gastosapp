import type { CurrencyType, MainCurrencyPreference, ExchangeRates } from '../types';

export function parseLocalizedNumber(
  value: string | number | null | undefined,
  options?: { allowSingleCommaThousands?: boolean }
): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (value == null) {
    return NaN;
  }

  const cleaned = String(value).trim().replace(/\s+/g, '');
  if (!cleaned) {
    return NaN;
  }

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');
  let normalized = cleaned;

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');
    if (lastComma > lastDot) {
      if (cleaned.indexOf(',') !== lastComma) {
        return NaN;
      }
      const intPart = cleaned.slice(0, lastComma);
      const fracPart = cleaned.slice(lastComma + 1);
      if (!/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(intPart)) {
        return NaN;
      }
      normalized = `${intPart.replace(/\./g, '')}.${fracPart}`;
    } else {
      if (cleaned.indexOf('.') !== lastDot) {
        return NaN;
      }
      const intPart = cleaned.slice(0, lastDot);
      const fracPart = cleaned.slice(lastDot + 1);
      if (!/^-?[1-9]\d{0,2}(,\d{3})+$/.test(intPart)) {
        return NaN;
      }
      normalized = `${intPart.replace(/,/g, '')}.${fracPart}`;
    }
  } else if (hasComma) {
    const firstComma = cleaned.indexOf(',');
    const lastComma = cleaned.lastIndexOf(',');
    if (firstComma !== lastComma) {
      if (!/^-?[1-9]\d{0,2}(,\d{3})+$/.test(cleaned)) {
        return NaN;
      }
      normalized = cleaned.replace(/,/g, '');
    } else if (
      options?.allowSingleCommaThousands !== false &&
      /^-?[1-9]\d{0,2},\d{3}$/.test(cleaned)
    ) {
      normalized = cleaned.replace(',', '');
    } else {
      normalized = cleaned.replace(',', '.');
    }
  } else if (hasDot) {
    const firstDot = cleaned.indexOf('.');
    const lastDot = cleaned.lastIndexOf('.');
    if (firstDot !== lastDot) {
      if (!/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(cleaned)) {
        return NaN;
      }
      normalized = cleaned.replace(/\./g, '');
    } else {
      normalized = cleaned;
    }
  }

  if (!/^-?(\d+(\.\d+)?|\.\d+)$/.test(normalized)) {
    return NaN;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function toNumeric(val: unknown): number {
  if (val == null) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const parsed = Number(val);
  return isNaN(parsed) ? 0 : parsed;
}

export function formatCurrencyAmount(
  amount: number | string | null | undefined,
  currency: CurrencyType | MainCurrencyPreference | string
): string {
  const val = toNumeric(amount);
  const cur = (currency || 'USD').toUpperCase();

  switch (cur) {
    case 'USD':
    case 'USD_BCV':
      return `$ ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'USD_CASH':
      return `$ Efectivo ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'EUR':
    case 'EUR_BCV':
      return `€ ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'USDT':
      return `${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
    case 'BS':
    case 'VES':
      return `Bs. ${val.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    default:
      return `${cur} ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}

export function isSameCurrency(itemCurrency: string, mainCurrency: MainCurrencyPreference): boolean {
  const cur = (itemCurrency || '').toUpperCase();
  if (mainCurrency === 'USD') return cur === 'USD' || cur === 'USD_BCV';
  if (mainCurrency === 'BS') return cur === 'BS' || cur === 'VES';
  if (mainCurrency === 'EUR') return cur === 'EUR' || cur === 'EUR_BCV';
  if (mainCurrency === 'USDT') return cur === 'USDT';
  return false;
}

export interface CurrencyItemLike {
  amount: number | string;
  currency: string;
  amount_usd?: number | string | null;
  amount_bs?: number | string | null;
  amount_eur?: number | string | null;
  amount_usdt?: number | string | null;
  rate_usd_bs?: number | string | null;
  rate_eur_bs?: number | string | null;
  rate_usdt_bs?: number | string | null;
}

export function convertItemAmountToMainCurrency(
  item: CurrencyItemLike,
  mainCurrency: MainCurrencyPreference,
  rates?: ExchangeRates | null
): number {
  const amount = toNumeric(item?.amount);
  const cur = (item?.currency || 'USD').toUpperCase();
  const rUsd = toNumeric(rates?.usd_bs);
  const rEur = toNumeric(rates?.eur_bs);
  const rUsdt = toNumeric(rates?.usdt_bs);
  const maxRefRate = Math.max(rUsd, rEur, rUsdt);

  const itemUsdRate = toNumeric(item?.rate_usd_bs);
  const itemEurRate = toNumeric(item?.rate_eur_bs);
  const itemUsdtRate = toNumeric(item?.rate_usdt_bs);
  const hasSnapshot = Boolean(
    itemUsdRate > 0 ||
    itemEurRate > 0 ||
    itemUsdtRate > 0 ||
    (item?.amount_bs != null && Number(item.amount_bs) > 0) ||
    (item?.amount_usd != null && Number(item.amount_usd) > 0) ||
    (item?.amount_eur != null && Number(item.amount_eur) > 0) ||
    (item?.amount_usdt != null && Number(item.amount_usdt) > 0)
  );

  const effUsd = itemUsdRate > 0 ? itemUsdRate : rUsd;
  const effEur = itemEurRate > 0 ? itemEurRate : rEur;
  const effUsdt = itemUsdtRate > 0 ? itemUsdtRate : rUsdt;

  // If item is already in matching currency
  if (isSameCurrency(cur, mainCurrency)) {
    return amount;
  }

  // 1. Target: USD
  if (mainCurrency === 'USD') {
    if (cur === 'USD_CASH') {
      const amtUsd = toNumeric(item.amount_usd);
      if (amtUsd > 0) {
        return amtUsd;
      }
      const amtBs = toNumeric(item.amount_bs);
      if (amtBs > 0 && effUsd > 0) {
        return amtBs / effUsd;
      }
      if (!hasSnapshot) {
        const liveAmtBs = amtBs || (amount * (maxRefRate > 0 ? maxRefRate : rUsd));
        if (rUsd > 0) {
          return liveAmtBs / rUsd;
        }
      }
      return amount;
    }
    if (item.amount_usd != null && !isNaN(Number(item.amount_usd)) && Number(item.amount_usd) > 0) {
      return Number(item.amount_usd);
    }
    if (cur === 'USD' || cur === 'USD_BCV') {
      return amount;
    }
    if (cur === 'BS' || cur === 'VES') {
      if (effUsd > 0) {
        return amount / effUsd;
      }
      return 0;
    }
    if (cur === 'EUR' || cur === 'EUR_BCV') {
      if (item.amount_bs != null && Number(item.amount_bs) > 0 && effUsd > 0) {
        return Number(item.amount_bs) / effUsd;
      }
      if (effEur > 0 && effUsd > 0) {
        return (amount * effEur) / effUsd;
      }
      return amount; // approximate 1:1 if missing
    }
    if (cur === 'USDT') {
      if (item.amount_bs != null && Number(item.amount_bs) > 0 && effUsd > 0) {
        return Number(item.amount_bs) / effUsd;
      }
      if (effUsdt > 0 && effUsd > 0) {
        return (amount * effUsdt) / effUsd;
      }
      return amount; // 1 USDT ≈ 1 USD
    }
    return amount;
  }

  // 2. Target: BS
  if (mainCurrency === 'BS') {
    if (item.amount_bs != null && !isNaN(Number(item.amount_bs)) && Number(item.amount_bs) > 0) {
      return Number(item.amount_bs);
    }
    if (cur === 'BS' || cur === 'VES') {
      return amount;
    }
    if (cur === 'USD_CASH') {
      const highestRate = Math.max(effUsd, effEur, effUsdt);
      if (highestRate > 0) {
        return amount * highestRate;
      }
      return 0;
    }
    if (cur === 'USD' || cur === 'USD_BCV') {
      if (effUsd > 0) {
        return amount * effUsd;
      }
      return 0;
    }
    if (cur === 'EUR' || cur === 'EUR_BCV') {
      if (effEur > 0) {
        return amount * effEur;
      }
      if (effUsd > 0) {
        return amount * effUsd;
      }
      return 0;
    }
    if (cur === 'USDT') {
      if (effUsdt > 0) {
        return amount * effUsdt;
      }
      if (effUsd > 0) {
        return amount * effUsd;
      }
      return 0;
    }
    return 0;
  }

  // 3. Target: EUR
  if (mainCurrency === 'EUR') {
    const storedEur = toNumeric(item.amount_eur);
    if (storedEur > 0) {
      return storedEur;
    }
    if (cur === 'EUR' || cur === 'EUR_BCV') {
      return amount;
    }
    const storedBs = toNumeric(item.amount_bs);
    const bsAmt = storedBs > 0 ? storedBs : convertItemAmountToMainCurrency(item, 'BS', rates);
    if (bsAmt > 0 && itemEurRate > 0) {
      return bsAmt / itemEurRate;
    }
    const storedUsd = toNumeric(item.amount_usd);
    if (storedUsd > 0) {
      return storedUsd;
    }
    if (bsAmt > 0 && itemUsdRate > 0) {
      return bsAmt / itemUsdRate;
    }
    return rEur > 0 ? bsAmt / rEur : 0;
  }

  // 4. Target: USDT
  if (mainCurrency === 'USDT') {
    const storedUsdt = toNumeric(item.amount_usdt);
    if (storedUsdt > 0) {
      return storedUsdt;
    }
    if (cur === 'USDT') {
      return amount;
    }
    const storedBs = toNumeric(item.amount_bs);
    const bsAmt = storedBs > 0 ? storedBs : convertItemAmountToMainCurrency(item, 'BS', rates);
    if (bsAmt > 0 && itemUsdtRate > 0) {
      return bsAmt / itemUsdtRate;
    }
    const storedUsd = toNumeric(item.amount_usd);
    if (storedUsd > 0) {
      return storedUsd;
    }
    if (bsAmt > 0 && itemUsdRate > 0) {
      return bsAmt / itemUsdRate;
    }
    return rUsdt > 0 ? bsAmt / rUsdt : 0;
  }

  return amount;
}

export function convertItemAmountToTargetCurrency(
  item: CurrencyItemLike,
  targetCurrency: CurrencyType | string,
  rates?: ExchangeRates | null
): number {
  const normalize = (c: CurrencyType | string): string => {
    const u = (c || '').toUpperCase();
    if (u === 'USD') return 'USD_BCV';
    if (u === 'EUR') return 'EUR_BCV';
    if (u === 'VES') return 'BS';
    return u;
  };

  const normItem = normalize(item?.currency);
  const normTarget = normalize(targetCurrency);

  if (normItem === normTarget) {
    return toNumeric(item?.amount);
  }

  if (normTarget === 'BS') {
    return convertItemAmountToMainCurrency(item, 'BS', rates);
  }
  if (normTarget === 'USD_BCV') {
    return convertItemAmountToMainCurrency(item, 'USD', rates);
  }
  if (normTarget === 'EUR_BCV') {
    return convertItemAmountToMainCurrency(item, 'EUR', rates);
  }
  if (normTarget === 'USDT') {
    return convertItemAmountToMainCurrency(item, 'USDT', rates);
  }

  if (normTarget === 'USD_CASH') {
    if (toNumeric(item?.amount_bs) > 0) {
      const histRates = [
        toNumeric(item?.rate_usd_bs),
        toNumeric(item?.rate_eur_bs),
        toNumeric(item?.rate_usdt_bs),
      ].filter((r) => r > 0);
      if (histRates.length > 0) {
        return toNumeric(item?.amount_bs) / Math.max(...histRates);
      }
    }

    const inBs = convertItemAmountToMainCurrency(item, 'BS', rates);
    const liveCashRate = Math.max(
      toNumeric(rates?.usd_bs),
      toNumeric(rates?.eur_bs),
      toNumeric(rates?.usdt_bs)
    );
    if (liveCashRate > 0) {
      return inBs / liveCashRate;
    }
    return toNumeric(item?.amount_usd) || toNumeric(item?.amount);
  }

  return toNumeric(item?.amount);
}

export function formatListCardAmounts(
  item: CurrencyItemLike,
  mainCurrency: MainCurrencyPreference,
  rates?: ExchangeRates | null,
  targetCurrencyOverride?: { amountInTarget: number | string; targetCurrency: string }
): { primaryAmount: string; secondaryAmount: string; isOriginalSameAsMain: boolean } {
  const converted = convertItemAmountToMainCurrency(item, mainCurrency, rates);
  const primaryAmount = formatCurrencyAmount(converted, mainCurrency);
  const isOriginalSameAsMain = isSameCurrency(item.currency, mainCurrency);

  let secondaryAmount = '';
  if (!isOriginalSameAsMain) {
    secondaryAmount = `Orig: ${formatCurrencyAmount(toNumeric(item.amount), item.currency)}`;
    if (targetCurrencyOverride && targetCurrencyOverride.targetCurrency !== item.currency) {
      secondaryAmount += ` · ${formatCurrencyAmount(toNumeric(targetCurrencyOverride.amountInTarget), targetCurrencyOverride.targetCurrency)}`;
    }
  } else {
    if (mainCurrency === 'BS') {
      const storedUsd = item.amount_usd != null && item.amount_usd !== '' && !isNaN(Number(item.amount_usd))
        ? Number(item.amount_usd)
        : null;
      const amountUsd = storedUsd != null && (storedUsd > 0 || toNumeric(item.amount) === 0)
        ? storedUsd
        : convertItemAmountToMainCurrency(item, 'USD', rates);
      secondaryAmount = `$ ${amountUsd.toFixed(2)} BCV`;
    } else {
      const storedBs = item.amount_bs != null && item.amount_bs !== '' && !isNaN(Number(item.amount_bs))
        ? Number(item.amount_bs)
        : null;
      const amountBs = storedBs != null && (storedBs > 0 || toNumeric(item.amount) === 0)
        ? storedBs
        : convertItemAmountToMainCurrency(item, 'BS', rates);
      secondaryAmount = `Bs. ${amountBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
  }

  return {
    primaryAmount,
    secondaryAmount,
    isOriginalSameAsMain,
  };
}

export function getHistoricalRateDisplay(
  item: {
    currency: string;
    amount?: number | string;
    amount_usd?: number | string | null;
    amount_bs?: number | string | null;
    rate_usd_bs?: number | string | null;
    rate_eur_bs?: number | string | null;
    rate_usdt_bs?: number | string | null;
  },
  fallbackRates?: ExchangeRates | null
): { label: string; valueText: string; secondaryRateText?: string; isHistorical: boolean } {
  const cur = (item?.currency || 'USD').toUpperCase();
  const amt = toNumeric(item?.amount);
  const amtBs = item?.amount_bs != null && !isNaN(Number(item.amount_bs)) ? Number(item.amount_bs) : null;

  const hasExplicitRates = Boolean(
    (item?.rate_usd_bs != null && Number(item.rate_usd_bs) > 0) ||
    (item?.rate_eur_bs != null && Number(item.rate_eur_bs) > 0) ||
    (item?.rate_usdt_bs != null && Number(item.rate_usdt_bs) > 0)
  );
  const hasAnyHistorical = hasExplicitRates || Boolean(amtBs != null && amtBs > 0);

  // Derive historical USD rate
  let usdRate: number | null = item?.rate_usd_bs != null && !isNaN(Number(item.rate_usd_bs)) ? Number(item.rate_usd_bs) : null;
  if (usdRate == null && (cur === 'USD' || cur === 'USD_BCV') && amt > 0 && amtBs != null) {
    usdRate = amtBs / amt;
  }
  const isUsdHistorical = usdRate != null && usdRate > 0;
  if (!usdRate && !hasAnyHistorical && fallbackRates?.usd_bs) {
    usdRate = Number(fallbackRates.usd_bs);
  }

  // Derive historical EUR rate
  let eurRate: number | null = item?.rate_eur_bs != null && !isNaN(Number(item.rate_eur_bs)) ? Number(item.rate_eur_bs) : null;
  if (eurRate == null && !hasExplicitRates && (cur === 'EUR' || cur === 'EUR_BCV') && amt > 0 && amtBs != null) {
    eurRate = amtBs / amt;
  }
  const isEurHistorical = eurRate != null && eurRate > 0;
  if (!eurRate && !hasAnyHistorical && fallbackRates?.eur_bs) {
    eurRate = Number(fallbackRates.eur_bs);
  }

  // Derive historical USDT rate
  let usdtRate: number | null = item?.rate_usdt_bs != null && !isNaN(Number(item.rate_usdt_bs)) ? Number(item.rate_usdt_bs) : null;
  if (usdtRate == null && !hasExplicitRates && cur === 'USDT' && amt > 0 && amtBs != null) {
    usdtRate = amtBs / amt;
  }
  const isUsdtHistorical = usdtRate != null && usdtRate > 0;
  if (!usdtRate && !hasAnyHistorical && fallbackRates?.usdt_bs) {
    usdtRate = Number(fallbackRates.usdt_bs);
  }

  if (cur === 'EUR' || cur === 'EUR_BCV') {
    if (eurRate == null && isUsdHistorical && usdRate && usdRate > 0) {
      return { label: 'Tasa BCV ref. registrada', valueText: `Bs. ${usdRate.toFixed(2)} / $`, isHistorical: true };
    }
    const rateVal = eurRate || 0;
    const isHistorical = isEurHistorical;
    const label = isHistorical ? 'Tasa Euro BCV registrada' : 'Tasa Euro BCV';
    const valueText = rateVal > 0 ? `Bs. ${rateVal.toFixed(2)} / €` : 'N/D';
    const secondaryRateText = usdRate && usdRate > 0 ? `Tasa USD: Bs. ${usdRate.toFixed(2)} / $` : undefined;
    return { label, valueText, secondaryRateText, isHistorical };
  }

  if (cur === 'USDT') {
    if (usdtRate == null && isUsdHistorical && usdRate && usdRate > 0) {
      return { label: 'Tasa BCV ref. registrada', valueText: `Bs. ${usdRate.toFixed(2)} / $`, isHistorical: true };
    }
    const rateVal = usdtRate || 0;
    const isHistorical = isUsdtHistorical;
    const label = isHistorical ? 'Tasa USDT registrada' : 'Tasa USDT';
    const valueText = rateVal > 0 ? `Bs. ${rateVal.toFixed(2)} / USDT` : 'N/D';
    const secondaryRateText = usdRate && usdRate > 0 ? `Tasa USD: Bs. ${usdRate.toFixed(2)} / $` : undefined;
    return { label, valueText, secondaryRateText, isHistorical };
  }

  if (cur === 'USD_CASH') {
    let effRate: number | null = null;
    let isHistorical = false;

    if (amt > 0 && amtBs != null && amtBs > 0) {
      effRate = amtBs / amt;
      isHistorical = true;
    } else {
      const histUsd = item?.rate_usd_bs != null && !isNaN(Number(item.rate_usd_bs)) ? Number(item.rate_usd_bs) : null;
      const histEur = item?.rate_eur_bs != null && !isNaN(Number(item.rate_eur_bs)) ? Number(item.rate_eur_bs) : null;
      const histUsdt = item?.rate_usdt_bs != null && !isNaN(Number(item.rate_usdt_bs)) ? Number(item.rate_usdt_bs) : null;
      const validHist = [histUsd, histEur, histUsdt].filter((r): r is number => r != null && r > 0);
      if (validHist.length > 0) {
        effRate = Math.max(...validHist);
        isHistorical = true;
      } else if (!hasAnyHistorical) {
        const fbUsd = toNumeric(fallbackRates?.usd_bs);
        const fbEur = toNumeric(fallbackRates?.eur_bs);
        const fbUsdt = toNumeric(fallbackRates?.usdt_bs);
        const validFb = [fbUsd, fbEur, fbUsdt].filter(r => r > 0);
        if (validFb.length > 0) {
          effRate = Math.max(...validFb);
          isHistorical = false;
        }
      }
    }

    let refUsd = isUsdHistorical
      ? usdRate
      : (!hasAnyHistorical && fallbackRates?.usd_bs ? Number(fallbackRates.usd_bs) : null);

    if (amtBs != null && amtBs > 0 && item?.amount_usd != null && Number(item.amount_usd) > 0) {
      const derivedBcvUsd = amtBs / Number(item.amount_usd);
      if (derivedBcvUsd > 0 && isFinite(derivedBcvUsd)) {
        if (usdRate == null || (effRate != null && Math.abs(usdRate - effRate) < 0.01)) {
          refUsd = derivedBcvUsd;
        }
      }
    }

    const rateVal = effRate || 0;
    const label = isHistorical ? 'Tasa Efectivo registrada' : 'Tasa Efectivo';
    const valueText = rateVal > 0 ? `Bs. ${rateVal.toFixed(2)} / $` : 'N/D';
    const secondaryRateText = refUsd && refUsd > 0 ? `BCV ref: Bs. ${refUsd.toFixed(2)} / $` : undefined;

    return { label, valueText, secondaryRateText, isHistorical };
  }

  if (cur === 'BS' || cur === 'VES') {
    const rateVal = usdRate || 0;
    const isHistorical = isUsdHistorical;
    const label = isHistorical ? 'Tasa BCV de ref. registrada' : 'Tasa BCV de referencia';
    const valueText = rateVal > 0 ? `Bs. ${rateVal.toFixed(2)} / $` : 'N/D';
    return { label, valueText, isHistorical };
  }

  // Default: USD / USD_BCV
  const rateVal = usdRate || 0;
  const isHistorical = isUsdHistorical;
  const label = isHistorical ? 'Tasa BCV registrada' : 'Tasa BCV';
  const valueText = rateVal > 0 ? `Bs. ${rateVal.toFixed(2)} / $` : 'N/D';
  return { label, valueText, isHistorical };
}

export function formatAmountForInput(value: number | string | null | undefined): string {
  if (value == null || value === '') return '';
  const num = parseLocalizedNumber(value);
  if (isNaN(num) || num === 0) return '';
  const rounded = Math.round((num + Number.EPSILON) * 10000) / 10000;
  return rounded.toString();
}

export function formatRateForInput(value: number | string | null | undefined): string {
  if (value == null || value === '') return '';
  const num = parseLocalizedNumber(value, { allowSingleCommaThousands: false });
  if (isNaN(num) || num === 0) return '';
  const rounded = Math.round((num + Number.EPSILON) * 10000) / 10000;
  return rounded.toString();
}

