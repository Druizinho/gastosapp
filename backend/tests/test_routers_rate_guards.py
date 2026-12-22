import inspect
import signal
import sys
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

# Bypass Windows sandbox socketpair permission block for ProactorEventLoop self-pipe
if sys.platform == "win32":
    try:
        from asyncio import proactor_events

        signal.set_wakeup_fd = lambda fd, **kw: -1
        proactor_events.BaseProactorEventLoop._make_self_pipe = lambda s: (
            setattr(s, "_ssock", MagicMock()),
            setattr(s, "_csock", MagicMock()),
        )
        proactor_events.BaseProactorEventLoop._close_self_pipe = lambda s: None
        proactor_events.BaseProactorEventLoop._loop_self_reading = lambda s, f=None: None
    except Exception:
        pass

backend_dir = Path(__file__).resolve().parent.parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from fastapi import HTTPException
from app import bcv_service, crud_budgets, models
from app.routers import expenses, incomes
from app.schemas import (
    CurrencyType,
    ExpenseCreate,
    ExpenseUpdate,
    IncomeCheckCreate,
    IncomeCreate,
    IncomeUpdate,
)


class TestRoutersRateGuards(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.user_id = uuid.uuid4()
        self.orig_last_valid_rates = bcv_service._last_valid_rates.copy()
        bcv_service._last_valid_rates = {
            "usd_bs": None,
            "eur_bs": None,
            "usdt_bs": None,
        }

    def tearDown(self):
        bcv_service._last_valid_rates = self.orig_last_valid_rates

    def test_read_list_endpoints_default_limit_is_1000(self):
        exp_limit = inspect.signature(expenses.read_expenses).parameters["limit"].default
        inc_limit = inspect.signature(incomes.read_incomes).parameters["limit"].default
        self.assertEqual(exp_limit, 1000)
        self.assertEqual(inc_limit, 1000)

    async def test_update_expense_passes_target_currency_and_ensures_rates(self):
        mock_db = AsyncMock()
        exp_id = uuid.uuid4()
        db_exp = MagicMock()
        db_exp.amount = Decimal("50")
        db_exp.currency = "USD_BCV"
        db_exp.date = date(2026, 2, 10)
        db_exp.rate_usd_bs = None
        db_exp.rate_eur_bs = Decimal("55.0")
        db_exp.rate_usdt_bs = None
        db_exp.amount_bs = None
        db_exp.amount_usd = None

        resolved_rates = {
            "usd_bs": None,
            "eur_bs": Decimal("55.0"),
            "usdt_bs": None,
        }
        ensured_rates = {
            "usd_bs": Decimal("50.0"),
            "eur_bs": Decimal("55.0"),
            "usdt_bs": None,
        }
        exp_up = ExpenseUpdate(currency=CurrencyType.BS, amount=Decimal("1000"))

        with patch("app.crud.get_expense", AsyncMock(return_value=db_exp)), \
             patch("app.crud.update_expense", AsyncMock()) as mock_update, \
             patch(
                 "app.bcv_service.resolve_rates_for_update",
                 AsyncMock(return_value=resolved_rates),
             ) as mock_resolve, \
             patch(
                 "app.bcv_service.ensure_rates_for_write",
                 AsyncMock(return_value=ensured_rates),
             ) as mock_ensure:
            await expenses.update_expense(
                expense_id=exp_id, expense=exp_up, db=mock_db, user_id=self.user_id
            )

        mock_resolve.assert_awaited_once_with(
            db_exp,
            target_date=date(2026, 2, 10),
            existing_date=date(2026, 2, 10),
            db=mock_db,
            target_currency="BS",
        )
        mock_ensure.assert_awaited_once_with(
            resolved_rates, "BS", None, date(2026, 2, 10), db=mock_db
        )
        mock_update.assert_awaited_once()
        self.assertEqual(mock_update.call_args.kwargs["extra_data"]["amount_usd"], Decimal("20.0000"))
        self.assertEqual(mock_update.call_args.kwargs["extra_data"]["rate_usd_bs"], Decimal("50.0"))

    async def test_update_income_passes_target_currency_and_ensures_rates(self):
        mock_db = AsyncMock()
        inc_id = uuid.uuid4()
        db_inc = MagicMock()
        db_inc.amount = Decimal("100")
        db_inc.currency = "USD_BCV"
        db_inc.date = date(2026, 2, 15)
        db_inc.rate_usd_bs = None
        db_inc.rate_eur_bs = Decimal("55.0")
        db_inc.rate_usdt_bs = None
        db_inc.amount_bs = None
        db_inc.amount_usd = None

        resolved_rates = {
            "usd_bs": None,
            "eur_bs": Decimal("55.0"),
            "usdt_bs": None,
        }
        ensured_rates = {
            "usd_bs": Decimal("50.0"),
            "eur_bs": Decimal("55.0"),
            "usdt_bs": None,
        }
        inc_up = IncomeUpdate(currency=CurrencyType.BS, amount=Decimal("2500"))

        with patch("app.crud_incomes.get_income", AsyncMock(return_value=db_inc)), \
             patch("app.crud_incomes.update_income", AsyncMock()) as mock_update, \
             patch(
                 "app.bcv_service.resolve_rates_for_update",
                 AsyncMock(return_value=resolved_rates),
             ) as mock_resolve, \
             patch(
                 "app.bcv_service.ensure_rates_for_write",
                 AsyncMock(return_value=ensured_rates),
             ) as mock_ensure:
            await incomes.update_income(
                income_id=inc_id, income=inc_up, db=mock_db, user_id=self.user_id
            )

        mock_resolve.assert_awaited_once_with(
            db_inc,
            target_date=date(2026, 2, 15),
            existing_date=date(2026, 2, 15),
            db=mock_db,
            target_currency="BS",
        )
        mock_ensure.assert_awaited_once_with(
            resolved_rates, "BS", None, date(2026, 2, 15), db=mock_db
        )
        mock_update.assert_awaited_once()
        self.assertEqual(mock_update.call_args.kwargs["extra_data"]["amount_usd"], Decimal("50.0000"))
        self.assertEqual(mock_update.call_args.kwargs["extra_data"]["rate_usd_bs"], Decimal("50.0"))

    async def test_create_expense_propagates_422_when_no_rate(self):
        mock_db = AsyncMock()
        exp_in = ExpenseCreate(
            amount=Decimal("500"),
            description="Compra",
            category="Alimentacion",
            date=date(2026, 1, 5),
            currency=CurrencyType.BS,
            manual_rate=None,
        )
        empty_rates = {"usd_bs": None, "eur_bs": None, "usdt_bs": None}
        err_422 = HTTPException(status_code=422, detail="No hay tasa BCV disponible")

        with patch("app.bcv_service.get_rates_for_date", AsyncMock(return_value=empty_rates)), \
             patch("app.bcv_service.ensure_rates_for_write", AsyncMock(side_effect=err_422)) as mock_ensure, \
             patch("app.crud.create_expense", AsyncMock()) as mock_create:
            with self.assertRaises(HTTPException) as ctx:
                await expenses.create_expense(expense=exp_in, db=mock_db, user_id=self.user_id)

        self.assertEqual(ctx.exception.status_code, 422)
        mock_ensure.assert_awaited_once_with(empty_rates, "BS", None, date(2026, 1, 5), db=mock_db)
        mock_create.assert_not_awaited()

    async def test_create_income_propagates_422_when_no_rate(self):
        mock_db = AsyncMock()
        inc_in = IncomeCreate(
            amount=Decimal("1000"),
            description="Pago",
            category="Salario",
            date=date(2026, 1, 5),
            currency=CurrencyType.BS,
            manual_rate=None,
        )
        empty_rates = {"usd_bs": None, "eur_bs": None, "usdt_bs": None}
        err_422 = HTTPException(status_code=422, detail="No hay tasa BCV disponible")

        with patch("app.bcv_service.get_rates_for_date", AsyncMock(return_value=empty_rates)), \
             patch("app.bcv_service.ensure_rates_for_write", AsyncMock(side_effect=err_422)) as mock_ensure, \
             patch("app.crud_incomes.create_income", AsyncMock()) as mock_create:
            with self.assertRaises(HTTPException) as ctx:
                await incomes.create_income(income=inc_in, db=mock_db, user_id=self.user_id)

        self.assertEqual(ctx.exception.status_code, 422)
        mock_ensure.assert_awaited_once_with(empty_rates, "BS", None, date(2026, 1, 5), db=mock_db)
        mock_create.assert_not_awaited()

    async def test_check_income_propagates_422_when_no_rate(self):
        mock_db = AsyncMock()
        est_id = uuid.uuid4()
        chk_in = IncomeCheckCreate(
            month_year="2026-01",
            real_amount=Decimal("1200"),
            currency=CurrencyType.BS,
            payment_date=date(2026, 1, 5),
            manual_rate=None,
        )
        empty_rates = {"usd_bs": None, "eur_bs": None, "usdt_bs": None}
        err_422 = HTTPException(status_code=422, detail="No hay tasa BCV disponible")

        with patch("app.bcv_service.get_rates_for_date", AsyncMock(return_value=empty_rates)), \
             patch("app.bcv_service.ensure_rates_for_write", AsyncMock(side_effect=err_422)) as mock_ensure, \
             patch("app.crud_incomes.check_income", AsyncMock()) as mock_check:
            with self.assertRaises(HTTPException) as ctx:
                await incomes.check_income(
                    income_id=est_id, check=chk_in, db=mock_db, user_id=self.user_id
                )

        self.assertEqual(ctx.exception.status_code, 422)
        mock_ensure.assert_awaited_once_with(empty_rates, "BS", None, date(2026, 1, 5), db=mock_db)
        mock_check.assert_not_awaited()

    def _build_budget_mock_db(self, budget, daily_rate_row):
        db = AsyncMock()
        db.commit = AsyncMock()
        db.flush = AsyncMock()
        db.rollback = AsyncMock()

        async def mock_execute(stmt, *args, **kwargs):
            res = MagicMock()
            res.unique.return_value = res
            stmt_str = str(stmt).lower()
            if "daily_rates" in stmt_str:
                res.scalars.return_value.first.return_value = daily_rate_row
                return res
            if "monthly_budgets" in stmt_str:
                res.scalars.return_value.all.return_value = [budget]
                return res
            if "categories" in stmt_str:
                res.scalars.return_value.all.return_value = ["Alimentacion"]
                return res
            res.all.return_value = []
            res.scalars.return_value.all.return_value = []
            res.scalars.return_value.first.return_value = None
            return res

        db.execute.side_effect = mock_execute
        return db

    def _make_primary_budget(self, amount=Decimal("191.00")):
        budget_id = uuid.uuid4()
        cl = models.BudgetCategoryLimit(
            id=uuid.uuid4(),
            budget_id=budget_id,
            category_name="Alimentacion",
            limit_amount=amount,
            currency="USD_BCV",
            notified_80=False,
            notified_100=False,
        )
        budget = models.MonthlyBudget(
            id=budget_id,
            user_id=self.user_id,
            month_year="2026-10",
            name="Presupuesto Principal",
            currency="USD_BCV",
            income_mode="manual",
            linked_income_id=None,
            manual_global_limit=None,
            is_confirmed=True,
            is_primary=True,
            notified_month_start=True,
        )
        budget.category_limits = [cl]
        return budget

    async def test_budget_view_falls_back_to_daily_rate_when_usd_bs_none(self):
        budget = self._make_primary_budget(Decimal("191.00"))
        daily_rate = MagicMock()
        daily_rate.usd_bs = Decimal("90.00")
        daily_rate.eur_bs = Decimal("100.00")
        daily_rate.usdt_bs = Decimal("110.00")
        db = self._build_budget_mock_db(budget, daily_rate)

        with patch(
            "app.bcv_service.get_rates_instant_or_cached",
            return_value={"usd_bs": None, "eur_bs": None, "usdt_bs": None},
        ):
            view = await crud_budgets.get_monthly_budget_view(
                db, self.user_id, "2026-10", allow_auto_clone=False, include_shared_with_me=False
            )

        self.assertEqual(view.global_limit_bs, Decimal("17190.00"))
        self.assertEqual(view.global_limit_eur, Decimal("171.90"))
        self.assertEqual(view.global_limit_usdt, Decimal("156.27"))
        cat_limit = next(c for c in view.category_limits if c.category_name == "Alimentacion")
        self.assertEqual(cat_limit.limit_bs, Decimal("17190.00"))
        self.assertEqual(cat_limit.limit_eur, Decimal("171.90"))
        self.assertEqual(cat_limit.limit_usdt, Decimal("156.27"))

    async def test_budget_view_falls_back_to_daily_rate_on_cold_start_sentinel(self):
        budget = self._make_primary_budget(Decimal("191.00"))
        daily_rate = MagicMock()
        daily_rate.usd_bs = Decimal("90.00")
        daily_rate.eur_bs = Decimal("100.00")
        daily_rate.usdt_bs = Decimal("110.00")
        db = self._build_budget_mock_db(budget, daily_rate)

        with patch(
            "app.bcv_service.get_rates_instant_or_cached",
            return_value={"usd_bs": 1.0, "eur_bs": 1.0, "usdt_bs": 1.0, "usd_cash_bs": 1.0},
        ):
            view = await crud_budgets.get_monthly_budget_view(
                db, self.user_id, "2026-10", allow_auto_clone=False, include_shared_with_me=False
            )

        self.assertEqual(view.global_limit_bs, Decimal("17190.00"))
        self.assertEqual(view.global_limit_eur, Decimal("171.90"))
        self.assertEqual(view.global_limit_usdt, Decimal("156.27"))

    async def test_budget_view_merges_only_missing_rates_from_daily_rate(self):
        budget = self._make_primary_budget(Decimal("100.00"))
        daily_rate = MagicMock()
        daily_rate.usd_bs = Decimal("80.00")
        daily_rate.eur_bs = Decimal("90.00")
        daily_rate.usdt_bs = Decimal("95.00")
        db = self._build_budget_mock_db(budget, daily_rate)

        with patch(
            "app.bcv_service.get_rates_instant_or_cached",
            return_value={"usd_bs": None, "eur_bs": Decimal("100.00"), "usdt_bs": Decimal("160.00")},
        ):
            view = await crud_budgets.get_monthly_budget_view(
                db, self.user_id, "2026-10", allow_auto_clone=False, include_shared_with_me=False
            )

        self.assertEqual(view.global_limit_bs, Decimal("8000.00"))
        self.assertEqual(view.global_limit_eur, Decimal("80.00"))
        self.assertEqual(view.global_limit_usdt, Decimal("50.00"))

    async def test_budget_view_clears_stale_sentinel_when_daily_rate_usdt_is_none(self):
        budget = self._make_primary_budget(Decimal("191.00"))
        daily_rate = MagicMock()
        daily_rate.usd_bs = Decimal("90.00")
        daily_rate.eur_bs = None
        daily_rate.usdt_bs = None
        db = self._build_budget_mock_db(budget, daily_rate)

        with patch(
            "app.bcv_service.get_rates_instant_or_cached",
            return_value={"usd_bs": 1.0, "eur_bs": 1.0, "usdt_bs": 1.0, "usd_cash_bs": 1.0},
        ):
            view = await crud_budgets.get_monthly_budget_view(
                db, self.user_id, "2026-10", allow_auto_clone=False, include_shared_with_me=False
            )

        self.assertEqual(view.global_limit_bs, Decimal("17190.00"))
        self.assertEqual(view.global_limit_usdt, Decimal("191.00"))
        self.assertEqual(view.global_limit_eur, Decimal("191.00"))

    async def test_check_and_notify_thresholds_uses_resolved_budget_rates(self):
        budget = self._make_primary_budget(Decimal("100.00"))
        cl = budget.category_limits[0]
        daily_rate = MagicMock()
        daily_rate.usd_bs = Decimal("100.00")
        daily_rate.eur_bs = None
        daily_rate.usdt_bs = None

        exp = models.Expense(
            id=uuid.uuid4(),
            user_id=self.user_id,
            description="Mercado",
            amount=Decimal("8500.00"),
            currency="BS",
            amount_bs=Decimal("8500.00"),
            amount_usd=None,
            category="Alimentacion",
            date=date(2026, 10, 5),
        )

        db = AsyncMock()
        db.commit = AsyncMock()
        db.rollback = AsyncMock()

        async def mock_execute(stmt, *args, **kwargs):
            res = MagicMock()
            res.unique.return_value = res
            stmt_str = str(stmt).lower()
            if "daily_rates" in stmt_str:
                res.scalars.return_value.first.return_value = daily_rate
                return res
            if "monthly_budgets" in stmt_str:
                res.scalars.return_value.all.return_value = [budget]
                return res
            if "expenses" in stmt_str:
                res.scalars.return_value.all.return_value = [exp]
                return res
            res.scalars.return_value.all.return_value = []
            res.scalars.return_value.first.return_value = None
            return res

        db.execute.side_effect = mock_execute

        with patch(
            "app.bcv_service.get_rates_instant_or_cached",
            return_value={"usd_bs": 1.0, "eur_bs": 1.0, "usdt_bs": 1.0, "usd_cash_bs": 1.0},
        ), patch("app.crud_budgets.send_notification_to_user", new_callable=AsyncMock):
            await crud_budgets.check_and_notify_budget_thresholds(
                db, self.user_id, date(2026, 10, 5), allow_notify=True
            )

        self.assertTrue(cl.notified_80)
        self.assertFalse(cl.notified_100)


if __name__ == "__main__":
    unittest.main()
