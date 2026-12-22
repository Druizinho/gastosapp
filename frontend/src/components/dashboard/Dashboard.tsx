import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { getExpenses, getSummaryRange, createExpense, updateExpense, deleteExpense, getMonthlyBudget, getCachedMonthlyBudget, createIncome, getRates } from '../../api';
import type { Expense, RangeSummaryResponse, ExpenseCreate, ExpenseUpdate, DateFilter, DatePreset, MonthlyBudgetResponse, IncomeCreate, IncomeUpdate, ExchangeRates } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useCategories } from '../../context/CategoriesContext';
import { useToast } from '../ui/Toast';
import Summary from './Summary';
import PeriodSelector from './PeriodSelector';
import ExpenseList from './ExpenseList';
import ExpenseForm from './ExpenseForm';
import ConfirmModal from '../ui/ConfirmModal';
import { WakeUpLoader, NotificationBell } from '../layout';
import { PushPermissionBanner } from '../settings/NotificationSettings';

const Dashboard: React.FC = () => {
  const { displayName, avatarUrl } = useAuth();
  const { categories } = useCategories();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  
  // Initialize filter from URL or default
  const [dateFilter, setDateFilter] = useState<DateFilter>(() => {
    const preset = (searchParams.get('preset') as DatePreset) || 'month';
    const from = searchParams.get('from') || undefined;
    const to = searchParams.get('to') || undefined;
    return { preset, from, to };
  });

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [summary, setSummary] = useState<RangeSummaryResponse | null>(null);
  const [monthlyBudget, setMonthlyBudget] = useState<MonthlyBudgetResponse | null>(null);
  const [rates, setRates] = useState<ExchangeRates | null>(null);
  const fetchRequestIdRef = useRef(0);
  
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState({ isOpen: false, expenseId: '' });

  const fetchData = useCallback(async (silent = false) => {
    const requestId = ++fetchRequestIdRef.current;
    if (!silent) setIsLoading(true);
    setLoadError(false);
    try {
      // Helper function to resolve dates based on preset
      const resolveDates = (filter: DateFilter) => {
        const today = new Date();
        const yyyyMmDd = (d: Date) =>
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        
        let from = filter.from;
        let to = filter.to;
        
        if (filter.preset === 'today') {
          from = yyyyMmDd(today);
          to = from;
        } else if (filter.preset === 'week') {
          const firstDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
          const lastDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() + 6);
          from = yyyyMmDd(firstDay);
          to = yyyyMmDd(lastDay);
        } else if (filter.preset === 'month') {
          const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
          const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0);
          from = yyyyMmDd(firstDay);
          to = yyyyMmDd(lastDay);
        } else if (filter.preset === 'year') {
          const firstDay = new Date(today.getFullYear(), 0, 1);
          const lastDay = new Date(today.getFullYear(), 11, 31);
          from = yyyyMmDd(firstDay);
          to = yyyyMmDd(lastDay);
        } else if (filter.preset === 'all') {
          from = '2000-01-01'; // Default long past
          to = yyyyMmDd(today);
        }
        
        return { from: from!, to: to! };
      };

      const resolved = resolveDates(dateFilter);

      // Si es "custom" pero no hay fechas, no podemos hacer fetch
      if (dateFilter.preset === 'custom' && (!dateFilter.from || !dateFilter.to)) {
        return;
      }

      if (dateFilter.preset === 'month') {
        const now = new Date();
        const localMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const monthYear = resolved.from ? resolved.from.slice(0, 7) : localMonthYear;
        const cachedBudget = getCachedMonthlyBudget(monthYear);
        if (cachedBudget && requestId === fetchRequestIdRef.current) {
          setMonthlyBudget(cachedBudget);
        }
        getMonthlyBudget(monthYear)
          .then((b) => {
            if (requestId !== fetchRequestIdRef.current) return;
            setMonthlyBudget(b);
          })
          .catch((err) => console.error('Error fetching monthly budget:', err));
      } else {
        setMonthlyBudget(null);
      }

      const [expensesData, summaryData, ratesData] = await Promise.all([
        getExpenses(resolved.from, resolved.to),
        getSummaryRange(resolved.from, resolved.to),
        getRates().catch((err) => {
          console.error('Error fetching rates:', err);
          return null;
        }),
      ]);
      if (requestId !== fetchRequestIdRef.current) return;
      setExpenses(expensesData);
      setSummary(summaryData);
      if (ratesData) setRates(ratesData);
    } catch (error) {
      if (requestId !== fetchRequestIdRef.current) return;
      console.error('Error fetching data:', error);
      setLoadError(true);
    } finally {
      if (requestId === fetchRequestIdRef.current) {
        setIsLoading(false);
        setIsInitialLoad(false);
      }
    }
  }, [dateFilter]);

  // Sync URL when filter changes
  useEffect(() => {
    const params = new URLSearchParams();
    params.set('preset', dateFilter.preset);
    if (dateFilter.from) params.set('from', dateFilter.from);
    if (dateFilter.to) params.set('to', dateFilter.to);
    
    // Preserve 'add' parameter if it exists
    if (searchParams.get('add') === 'true') {
      params.set('add', 'true');
    }
    
    if (params.toString() !== searchParams.toString()) {
      setSearchParams(params, { replace: true });
    }
    
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFilter]);

  // Listen to external data changes (e.g. global + modal in BottomNav/AppLayout)
  useEffect(() => {
    const handleDataChanged = () => {
      fetchData(true);
    };
    window.addEventListener('gastosapp:data-changed', handleDataChanged);
    return () => {
      window.removeEventListener('gastosapp:data-changed', handleDataChanged);
    };
  }, [fetchData]);

  // Handle 'add' URL param to open form
  useEffect(() => {
    if (searchParams.get('add') === 'true') {
      setEditingExpense(null);
      setIsFormOpen(true);
    } else {
      setIsFormOpen(false);
    }
  }, [searchParams]);

  const handleCreateOrUpdate = async (data: ExpenseCreate | ExpenseUpdate) => {
    try {
      if (editingExpense) {
        await updateExpense(editingExpense.id, data as ExpenseUpdate);
      } else {
        await createExpense(data as ExpenseCreate);
      }
      handleCloseForm();
      await fetchData(true);
    } catch (error) {
      console.error('Error saving expense:', error);
      throw error;
    }
  };

  const handleIncomeSubmit = async (data: IncomeCreate | IncomeUpdate) => {
    try {
      await createIncome(data as IncomeCreate);
      handleCloseForm();
      await fetchData(true);
      toast.success('Ingreso registrado', {
        duration: 5000,
        action: {
          label: 'Ver ingresos',
          onClick: () => navigate('/herramientas/ingresos'),
        },
      });
    } catch (error) {
      console.error('Error saving income:', error);
      throw error;
    }
  };

  const handleCloseForm = () => {
    setEditingExpense(null);
    setIsFormOpen(false);
    // Remove 'add' from URL
    if (searchParams.get('add') === 'true') {
      const newParams = new URLSearchParams(searchParams);
      newParams.delete('add');
      setSearchParams(newParams, { replace: true });
    }
  };

  const handleConfirmDelete = async () => {
    try {
      await deleteExpense(confirmDelete.expenseId);
      await fetchData(true);
    } catch (error) {
      console.error('Error deleting expense:', error);
      alert('Failed to delete expense');
    } finally {
      setConfirmDelete({ isOpen: false, expenseId: '' });
    }
  };

  const setShowExpenseForm = (show: boolean) => {
    if (!show) {
      handleCloseForm();
    } else {
      setIsFormOpen(true);
    }
  };

  // Get user initials for avatar
  const getInitials = (name: string) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  };

  const handleEditExpense = useCallback((e: Expense) => {
    setEditingExpense(e);
    setIsFormOpen(true);
  }, []);

  const handleDeleteExpense = useCallback((id: string) => {
    setConfirmDelete({ isOpen: true, expenseId: id });
  }, []);

  return (
    <div className="dashboard-container">
      {/* Top Header */}
      <header className="dashboard-header">
        <div className="dashboard-user">
          <div className="dashboard-avatar">
            {avatarUrl ? (
              <img src={avatarUrl} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
            ) : (
              getInitials(displayName)
            )}
          </div>
          <div>
            <div className="dashboard-greeting-sub">Bienvenido,</div>
            <div className="dashboard-greeting-name">{displayName}</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <NotificationBell />
        </div>
      </header>

      <main style={{ opacity: isLoading && !isInitialLoad ? 0.5 : 1, pointerEvents: isLoading ? 'none' : 'auto', transition: 'opacity 0.2s' }}>
        {loadError ? (
          <div className="soft-card" style={{ padding: '2.5rem 1.5rem', textAlign: 'center', marginTop: '2rem' }}>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.95rem' }}>
              No se pudo conectar con el servidor. Puede que esté iniciando tras unos minutos de inactividad.
            </p>
            <button
              type="button"
              onClick={() => { setIsLoading(true); setIsInitialLoad(true); fetchData(); }}
              className="tactile-press dashboard-retry-btn"
            >
              Reintentar conexión
            </button>
          </div>
        ) : isLoading && isInitialLoad ? (
          <WakeUpLoader />
        ) : (
          <>
            <PushPermissionBanner />
            <PeriodSelector filter={dateFilter} onChange={setDateFilter} />
            <Summary summary={summary} dateFilter={dateFilter} categories={categories} monthlyBudget={monthlyBudget} rates={rates} />
            <div className="list-header mt-8 mb-4">
              <h2>Gastos del Período</h2>
            </div>
            <ExpenseList 
              expenses={expenses} 
              categories={categories}
              rates={rates}
              onEdit={handleEditExpense} 
              onDelete={handleDeleteExpense}
            />
          </>
        )}
      </main>

      <ConfirmModal 
        isOpen={confirmDelete.isOpen}
        title="¿Borrar gasto?"
        message="¿Seguro que quieres borrar este gasto? Esta acción no se puede deshacer."
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDelete({ isOpen: false, expenseId: '' })}
      />

      {isFormOpen && (
        <div
          className="modal-backdrop-wrapper"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowExpenseForm(false);
          }}
        >
          <ExpenseForm 
            initialData={editingExpense}
            onSubmit={handleCreateOrUpdate}
            onIncomeSubmit={handleIncomeSubmit}
            onCancel={handleCloseForm}
            onCategoriesChanged={() => fetchData(true)}
          />
        </div>
      )}
    </div>
  );
};

export default Dashboard;
