import { useState, useEffect, useContext, useRef } from 'react';
import type { ExpenseCreate, ExpenseUpdate, Expense, CurrencyType, ExchangeRates, Income, IncomeCreate, IncomeUpdate, EstimatedIncome } from '../../types';
import { CURRENCY_OPTIONS, getCurrencyLabel } from '../../types';
import { getRates, getMonthlyIncomes } from '../../api';
import { CategorySelect, ExchangeRateField, getInitialManualRate, resolveSubmittedManualRate, computeCrossCurrencyEquivalent } from '../common';
import { useCategories } from '../../context/CategoriesContext';
import { SegmentedTabs } from '../ui/SegmentedTabs';
import { ToastContext } from '../ui/Toast';
import { formatAmountForInput, convertItemAmountToTargetCurrency, parseLocalizedNumber } from '../../utils/currencyFormat';

interface ExpenseFormProps {
  initialData?: Expense | null;
  initialIncomeData?: Income | null;
  defaultMode?: 'expense' | 'income';
  onSubmit: (data: ExpenseCreate | ExpenseUpdate) => Promise<void>;
  onIncomeSubmit?: (data: IncomeCreate | IncomeUpdate) => Promise<void>;
  onCancel: () => void;
  onCategoriesChanged?: () => void;
}

const getLocalToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const ExpenseForm: React.FC<ExpenseFormProps> = ({
  initialData,
  initialIncomeData,
  defaultMode = 'expense',
  onSubmit,
  onIncomeSubmit,
  onCancel,
  onCategoriesChanged,
}) => {
  const { categories, incomeCategories, refreshCategories } = useCategories();
  const toast = useContext(ToastContext);
  const isEditing = Boolean(initialData || initialIncomeData);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [mode, setMode] = useState<'expense' | 'income'>(
    initialIncomeData ? 'income' : (initialData ? 'expense' : defaultMode)
  );

  const [amount, setAmount] = useState<string>(
    formatAmountForInput(initialIncomeData ? initialIncomeData.amount : initialData?.amount)
  );
  const [description, setDescription] = useState<string>(
    initialIncomeData ? initialIncomeData.description : (initialData?.description || '')
  );
  const [category, setCategory] = useState<string>(() => {
    if (initialIncomeData) return initialIncomeData.category || 'Otros ingresos';
    if (initialData) return initialData.category;
    if (defaultMode === 'income') return 'Otros ingresos';
    return categories[0]?.name || 'Sin Categoría';
  });
  const [date, setDate] = useState<string>(
    initialIncomeData ? initialIncomeData.date : (initialData?.date || getLocalToday())
  );
  const [currency, setCurrency] = useState<CurrencyType>(
    initialIncomeData ? initialIncomeData.currency : (initialData?.currency || 'BS')
  );
  const [manualRate, setManualRate] = useState<string>(() => {
    return getInitialManualRate(initialIncomeData || initialData);
  });
  const [showManualRate, setShowManualRate] = useState<boolean>(() => {
    return Boolean(getInitialManualRate(initialIncomeData || initialData));
  });

  const [rates, setRates] = useState<ExchangeRates | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const [pendingTemplates, setPendingTemplates] = useState<EstimatedIncome[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');

  useEffect(() => {
    if (initialIncomeData) {
      setMode('income');
      setAmount(formatAmountForInput(initialIncomeData.amount));
      setDescription(initialIncomeData.description);
      setCategory(initialIncomeData.category || 'Otros ingresos');
      setDate(initialIncomeData.date);
      setCurrency(initialIncomeData.currency);

      const initRate = getInitialManualRate(initialIncomeData);
      setManualRate(initRate);
      setShowManualRate(Boolean(initRate));
    } else if (initialData) {
      setMode('expense');
      setAmount(formatAmountForInput(initialData.amount));
      setDescription(initialData.description);
      setCategory(initialData.category);
      setDate(initialData.date);
      setCurrency(initialData.currency);

      const initRate = getInitialManualRate(initialData);
      setManualRate(initRate);
      setShowManualRate(Boolean(initRate));
    }
  }, [initialData, initialIncomeData]);

  useEffect(() => {
    if (initialData || initialIncomeData) return;

    if (mode === 'income') {
      setCategory((prev) => {
        const categoryExistsInIncome = incomeCategories.some(
          (c) => c.name.toLowerCase() === prev?.trim().toLowerCase()
        );
        if (!categoryExistsInIncome || prev === 'Sin Categoría') {
          return incomeCategories.find((c) => c.name === 'Otros ingresos')?.name
            || incomeCategories[0]?.name
            || 'Otros ingresos';
        }
        return prev;
      });
    } else {
      setCategory((prev) => {
        const categoryExistsInExpense = categories.some(
          (c) => c.name.toLowerCase() === prev?.trim().toLowerCase()
        );
        if (!categoryExistsInExpense || prev === 'Otros ingresos' || !prev) {
          return categories[0]?.name || 'Sin Categoría';
        }
        return prev;
      });
    }
  }, [initialData, initialIncomeData, categories, incomeCategories, mode]);

  useEffect(() => {
    const fetchRates = async () => {
      try {
        const currentRates = await getRates(date || undefined);
        setRates(currentRates);
      } catch (err) {
        console.error('Failed to load exchange rates inside form', err);
      }
    };
    fetchRates();
  }, [date]);

  const monthYear = date ? date.slice(0, 7) : getLocalToday().slice(0, 7);

  useEffect(() => {
    if (mode !== 'income' || initialIncomeData) {
      setPendingTemplates([]);
      setSelectedTemplateId('');
      return;
    }

    let cancelled = false;
    getMonthlyIncomes(monthYear)
      .then((data) => {
        if (cancelled) return;
        const filtered = (data || []).filter((item) => {
          if (!item.is_active) return false;
          const check = item.checks?.find((c) => c.month_year === monthYear) || item.checks?.[0];
          return !check || check.is_partial;
        });
        setPendingTemplates(filtered);
      })
      .catch((err) => {
        console.error("Failed to fetch monthly incomes", err);
        setPendingTemplates([]);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, monthYear, initialIncomeData]);

  const handleModeChange = (newMode: 'expense' | 'income') => {
    setMode(newMode);
    if (newMode === 'income') {
      const defaultIncomeCat = incomeCategories.find((c) => c.name === 'Otros ingresos')?.name
        || incomeCategories[0]?.name
        || 'Otros ingresos';
      setCategory(defaultIncomeCat);
    } else {
      setSelectedTemplateId('');
      setCategory(categories[0]?.name || 'Sin Categoría');
    }
  };

  const handleTemplateChange = (eOrId: React.ChangeEvent<HTMLSelectElement> | string) => {
    const tplId = typeof eOrId === 'string' ? eOrId : eOrId.target.value;
    const prevTemplateId = selectedTemplateId;
    setSelectedTemplateId(tplId);
    if (!tplId) return;

    const tpl = pendingTemplates.find((t) => t.id === tplId);
    if (!tpl) return;

    if (tpl.currency) {
      setCurrency(tpl.currency);
    }
    setCategory(tpl.category || 'Otros ingresos');

    const isPrevTplName = pendingTemplates.some((t) => t.name.slice(0, 50) === description.trim());
    if (!description.trim() || isPrevTplName) {
      setDescription(tpl.name.slice(0, 50));
    }

    const check = tpl.checks?.find((c) => c.month_year === monthYear) || tpl.checks?.[0];
    const expectedNum = Number(tpl.expected_amount) || 0;
    const realNum = check
      ? convertItemAmountToTargetCurrency(
          {
            amount: check.real_amount,
            currency: check.currency,
            amount_bs: (check as any).amount_bs,
            amount_usd: (check as any).amount_usd,
            amount_eur: (check as any).amount_eur,
            amount_usdt: (check as any).amount_usdt,
            rate_usd_bs: (check as any).rate_usd_bs,
            rate_eur_bs: (check as any).rate_eur_bs,
            rate_usdt_bs: (check as any).rate_usdt_bs,
          },
          tpl.currency,
          rates
        )
      : 0;
    const remaining = check && check.is_partial && expectedNum > realNum
      ? Number((expectedNum - realNum).toFixed(2))
      : expectedNum;
    const currentParsedAmount = parseLocalizedNumber(amount);
    if (
      remaining > 0 &&
      (!amount.trim() || !Number.isFinite(currentParsedAmount) || currentParsedAmount <= 0 || prevTemplateId !== tplId)
    ) {
      setAmount(formatAmountForInput(remaining));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitError(null);

    let effectiveCategory = category?.trim();
    if (mode === 'income') {
      const isValid = incomeCategories.length === 0 || incomeCategories.some(
        (c) => c.name.toLowerCase() === effectiveCategory?.toLowerCase()
      );
      if (!isValid || !effectiveCategory || effectiveCategory === 'Sin Categoría') {
        effectiveCategory = incomeCategories.find((c) => c.name === 'Otros ingresos')?.name
          || incomeCategories[0]?.name
          || 'Otros ingresos';
      }
    } else {
      const isValid = categories.length === 0 || categories.some(
        (c) => c.name.toLowerCase() === effectiveCategory?.toLowerCase()
      );
      if (!isValid || !effectiveCategory || effectiveCategory === 'Otros ingresos') {
        effectiveCategory = categories[0]?.name || 'Sin Categoría';
      }
    }

    if (!amount || !description || !effectiveCategory) {
      submittingRef.current = false;
      return;
    }

    setIsSubmitting(true);
    try {
      const parsedAmount = parseLocalizedNumber(amount);
      const effectiveRates = rates;
      const parsedManualRate = resolveSubmittedManualRate({
        manualRate,
        initialData: mode === 'income' ? initialIncomeData : initialData,
        currency,
        date,
        initialDate: mode === 'income' ? initialIncomeData?.date : initialData?.date,
        rates: effectiveRates,
      });

      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        const errorMsg = 'Por favor ingresa un monto válido mayor a 0';
        setSubmitError(errorMsg);
        if (toast) toast.error(errorMsg);
        return;
      }

      if (mode === 'income') {
        if (initialIncomeData) {
          if (onIncomeSubmit) {
            await onIncomeSubmit({
              amount: parsedAmount,
              description,
              category: effectiveCategory,
              date,
              currency,
              manual_rate: parsedManualRate,
            } as IncomeUpdate);
          }
        } else {
          if (onIncomeSubmit) {
            let incomeCheckTarget = null;
            if (selectedTemplateId) {
              const tpl = pendingTemplates.find((t) => t.id === selectedTemplateId);
              const check = tpl?.checks?.find((c) => c.month_year === date.slice(0, 7)) || tpl?.checks?.[0];
              const alreadyPaid = check && tpl
                ? convertItemAmountToTargetCurrency(
                    {
                      amount: check.real_amount,
                      currency: check.currency,
                      amount_bs: (check as any).amount_bs,
                      amount_usd: (check as any).amount_usd,
                      amount_eur: (check as any).amount_eur,
                      amount_usdt: (check as any).amount_usdt,
                      rate_usd_bs: (check as any).rate_usd_bs,
                      rate_eur_bs: (check as any).rate_eur_bs,
                      rate_usdt_bs: (check as any).rate_usdt_bs,
                    },
                    tpl.currency,
                    rates
                  )
                : 0;
              const expectedNum = Number(tpl?.expected_amount) || 0;
              const parsedInTplCurrency = tpl
                ? computeCrossCurrencyEquivalent({
                    amount: parsedAmount,
                    fromCurrency: currency,
                    targetCurrency: tpl.currency,
                    rates: effectiveRates,
                    manualRate,
                  }).convertedEquivalent ?? parsedAmount
                : parsedAmount;
              const isPartialPayment = expectedNum > 0 ? (alreadyPaid + parsedInTplCurrency) < (expectedNum - 0.01) : false;

              incomeCheckTarget = {
                estimated_income_id: selectedTemplateId,
                month_year: date.slice(0, 7),
                is_partial: isPartialPayment,
              };
            }

            const createData: IncomeCreate = {
              amount: parsedAmount,
              description,
              category: effectiveCategory,
              date,
              currency,
              manual_rate: parsedManualRate,
              income_check_target: incomeCheckTarget,
            };
            await onIncomeSubmit(createData);
          }
        }
      } else {
        await onSubmit({
          amount: parsedAmount,
          description,
          category: effectiveCategory,
          date,
          currency,
          manual_rate: parsedManualRate,
        });
      }

      if (!initialData && !initialIncomeData) {
        setAmount('');
        setDescription('');
        setSelectedTemplateId('');
        setManualRate('');
        setShowManualRate(false);
      }
    } catch (err: any) {
      console.error('Error saving:', err);
      const msg = err?.response?.data?.detail || err?.message || 'Error al guardar. Inténtalo de nuevo.';
      const errorMsg = typeof msg === 'string' ? msg : 'Error al guardar';
      setSubmitError(errorMsg);
      if (toast) {
        toast.error(errorMsg);
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="expense-form-container" onClick={(e) => e.stopPropagation()}>
        <h2>
          {mode === 'income'
            ? (initialIncomeData ? 'Editar Ingreso' : 'Nuevo Ingreso')
            : (initialData ? 'Editar Gasto' : 'Añadir Gasto')}
        </h2>

        {!isEditing && (
          <div style={{ marginBottom: '1.25rem' }}>
            <SegmentedTabs<'expense' | 'income'>
              tabs={[
                { id: 'expense', label: 'Gasto' },
                { id: 'income', label: 'Ingreso' },
              ]}
              activeTab={mode}
              onChange={handleModeChange}
              activeColor={mode === 'income' ? 'var(--tool-income, #3B82F6)' : 'var(--expense-color, #EF4444)'}
            />
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {mode === 'income' && !initialIncomeData && (
            <div className="form-group">
              <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>¿Corresponde a un cobro pendiente?</span>
                <span className="form-hint-inline">(Opcional)</span>
              </label>
              <select value={selectedTemplateId} onChange={handleTemplateChange}>
                <option value="">Ninguno (ingreso suelto)</option>
                {pendingTemplates.map((tpl) => {
                  const check = tpl.checks?.find((c) => c.month_year === monthYear) || tpl.checks?.[0];
                  const paidInTpl = check
                    ? convertItemAmountToTargetCurrency(
                        {
                          amount: check.real_amount,
                          currency: check.currency,
                          amount_bs: (check as any).amount_bs,
                          amount_usd: (check as any).amount_usd,
                          amount_eur: (check as any).amount_eur,
                          amount_usdt: (check as any).amount_usdt,
                          rate_usd_bs: (check as any).rate_usd_bs,
                          rate_eur_bs: (check as any).rate_eur_bs,
                          rate_usdt_bs: (check as any).rate_usdt_bs,
                        },
                        tpl.currency,
                        rates
                      )
                    : 0;
                  const remaining = check?.is_partial && Number(tpl.expected_amount) > paidInTpl
                    ? Number(tpl.expected_amount) - paidInTpl
                    : Number(tpl.expected_amount);
                  const currLabel = getCurrencyLabel(tpl.currency);
                  const conciseStatus = check?.is_partial
                    ? `· Resta ${currLabel} ${formatAmountForInput(remaining)}`
                    : `· ${currLabel} ${formatAmountForInput(tpl.expected_amount)}`;
                  return (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} {conciseStatus}
                    </option>
                  );
                })}
              </select>

              {selectedTemplateId && (() => {
                const tpl = pendingTemplates.find((t) => t.id === selectedTemplateId);
                if (!tpl) return null;
                const check = tpl.checks?.find((c) => c.month_year === monthYear) || tpl.checks?.[0];
                const expectedNum = Number(tpl.expected_amount) || 0;
                const realNum = check
                  ? convertItemAmountToTargetCurrency(
                      {
                        amount: check.real_amount,
                        currency: check.currency,
                        amount_bs: (check as any).amount_bs,
                        amount_usd: (check as any).amount_usd,
                        amount_eur: (check as any).amount_eur,
                        amount_usdt: (check as any).amount_usdt,
                        rate_usd_bs: (check as any).rate_usd_bs,
                        rate_eur_bs: (check as any).rate_eur_bs,
                        rate_usdt_bs: (check as any).rate_usdt_bs,
                      },
                      tpl.currency,
                      rates
                    )
                  : 0;
                const remaining = check?.is_partial && expectedNum > realNum ? expectedNum - realNum : expectedNum;
                const isPartial = Boolean(check?.is_partial);

                return (
                  <div style={{
                    marginTop: '0.65rem',
                    padding: '0.75rem 1rem',
                    borderRadius: 'var(--radius-sm, 12px)',
                    background: 'rgba(59, 130, 246, 0.05)',
                    border: '1px solid rgba(59, 130, 246, 0.2)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                        {tpl.name}
                      </span>
                      <span style={{
                        fontSize: '0.7rem',
                        fontWeight: 600,
                        padding: '0.15rem 0.5rem',
                        borderRadius: 'var(--radius-full)',
                        background: isPartial ? 'rgba(245, 158, 11, 0.12)' : 'rgba(59, 130, 246, 0.12)',
                        color: isPartial ? '#D97706' : '#2563EB',
                      }}>
                        {isPartial ? 'Pago Parcial Previo' : 'Cobro Completo'}
                      </span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.5rem', fontSize: '0.75rem' }}>
                      <div>
                        <span style={{ color: 'var(--text-tertiary)', display: 'block' }}>Esperado</span>
                        <strong style={{ color: 'var(--text-primary)' }}>{getCurrencyLabel(tpl.currency)} {formatAmountForInput(expectedNum)}</strong>
                      </div>
                      <div>
                        <span style={{ color: 'var(--text-tertiary)', display: 'block' }}>Recibido</span>
                        <strong style={{ color: isPartial ? '#D97706' : 'var(--text-secondary)' }}>{getCurrencyLabel(tpl.currency)} {formatAmountForInput(realNum)}</strong>
                      </div>
                      <div>
                        <span style={{ color: 'var(--text-tertiary)', display: 'block' }}>Resta</span>
                        <strong style={{ color: '#2563EB' }}>{getCurrencyLabel(tpl.currency)} {formatAmountForInput(remaining)}</strong>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="form-group row">
            <div className="form-group half">
              <label>Monto</label>
              <input
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
                required
                placeholder="0.00"
              />
            </div>
            <div className="form-group half">
              <label>Moneda</label>
              <select
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value as CurrencyType);
                  setManualRate('');
                  setShowManualRate(false);
                }}
                required
              >
                {CURRENCY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Exchange Rate Section */}
          <ExchangeRateField
            currency={currency}
            rates={rates}
            manualRate={manualRate}
            onManualRateChange={setManualRate}
            isEditing={isEditing}
            showManualRate={showManualRate}
            onShowManualRateChange={setShowManualRate}
            mode={mode}
          />


          <div className="form-group">
            <label>Descripción</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
              maxLength={50}
              placeholder={
                mode === 'income'
                  ? "¿De qué fue el ingreso? (Max. 50 caracteres)"
                  : "¿Qué compraste? (Max. 50 caracteres)"
              }
            />
          </div>

          <div className="form-group row">
            <div className="form-group half">
              <CategorySelect
                label="Categoría"
                value={category}
                onChange={(newCat) => setCategory(newCat)}
                categories={mode === 'income' ? incomeCategories : categories}
                {...({ kind: mode } as any)}
                onCategoryCreated={() => {
                  refreshCategories();
                  onCategoriesChanged?.();
                }}
                required
              />
            </div>
            <div className="form-group half">
              <label>Fecha</label>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setManualRate('');
                  setShowManualRate(false);
                }}
                required
              />
            </div>
          </div>

          {submitError && (
            <div
              style={{
                marginBottom: '1rem',
                padding: '0.75rem',
                background: 'rgba(239, 68, 68, 0.1)',
                color: '#ef4444',
                borderRadius: '8px',
                fontSize: '0.85rem',
                border: '1px solid rgba(239, 68, 68, 0.2)',
              }}
            >
              {submitError}
            </div>
          )}

          <div className="form-actions">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="btn-cancel"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="btn-submit"
            >
              {isSubmitting ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export { ExpenseForm };
export default ExpenseForm;
