import inspect
import signal
import sys
import unittest
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.compiler import compiles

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

from app import crud, crud_debts, crud_incomes, models, schemas


@compiles(PG_UUID, "sqlite")
def _compile_pg_uuid_sqlite(type_, compiler, **kw):
    return "CHAR(36)"


class _AsyncSQLiteSessionAdapter:
    """Wraps a synchronous SQLAlchemy SQLite connection behind an async execute() API."""

    def __init__(self, conn):
        self._conn = conn

    async def execute(self, stmt, *args, **kwargs):
        return self._conn.execute(stmt, *args, **kwargs)


class TestFinancialConsistency(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.user_id = uuid.uuid4()

    def _create_sqlite_summary_engine(self):
        engine = create_engine("sqlite:///:memory:")
        models.Expense.__table__.create(engine)
        models.Income.__table__.create(engine)
        return engine

    def test_default_pagination_limits_are_1000(self):
        exp_limit = inspect.signature(crud.get_expenses).parameters["limit"].default
        inc_limit = inspect.signature(crud_incomes.get_incomes).parameters["limit"].default
        self.assertEqual(exp_limit, 1000)
        self.assertEqual(inc_limit, 1000)

    async def test_get_summary_and_range_compute_effective_eur_and_usdt_in_sql(self):
        engine = self._create_sqlite_summary_engine()
        target_day = date(2026, 6, 15)

        try:
            with engine.begin() as conn:
                conn.execute(
                    models.Expense.__table__.insert(),
                    [
                        {
                            "id": uuid.uuid4(),
                            "user_id": self.user_id,
                            "amount": Decimal("1100"),
                            "description": "Legacy BS expense missing EUR/USDT",
                            "category": "Alimentacion",
                            "date": target_day,
                            "currency": "BS",
                            "amount_bs": Decimal("1100"),
                            "amount_usd": Decimal("25"),
                            "amount_eur": None,
                            "amount_usdt": None,
                            "rate_usd_bs": Decimal("44"),
                            "rate_eur_bs": Decimal("55"),
                            "rate_usdt_bs": Decimal("50"),
                        },
                        {
                            "id": uuid.uuid4(),
                            "user_id": self.user_id,
                            "amount": Decimal("10"),
                            "description": "Fallback USD when rates missing",
                            "category": "Transporte",
                            "date": target_day,
                            "currency": "USD_BCV",
                            "amount_bs": Decimal("440"),
                            "amount_usd": Decimal("10"),
                            "amount_eur": None,
                            "amount_usdt": None,
                            "rate_usd_bs": Decimal("44"),
                            "rate_eur_bs": None,
                            "rate_usdt_bs": Decimal("0"),
                        },
                        {
                            "id": uuid.uuid4(),
                            "user_id": self.user_id,
                            "amount": Decimal("15"),
                            "description": "Fallback USD when amount_bs is zero",
                            "category": "Salud",
                            "date": target_day,
                            "currency": "USD_BCV",
                            "amount_bs": Decimal("0"),
                            "amount_usd": Decimal("15"),
                            "amount_eur": None,
                            "amount_usdt": None,
                            "rate_usd_bs": Decimal("44"),
                            "rate_eur_bs": Decimal("55"),
                            "rate_usdt_bs": Decimal("50"),
                        },
                    ],
                )
                conn.execute(
                    models.Income.__table__.insert(),
                    [
                        {
                            "id": uuid.uuid4(),
                            "user_id": self.user_id,
                            "amount": Decimal("1100"),
                            "description": "Legacy BS income missing EUR/USDT",
                            "category": "Salario",
                            "date": target_day,
                            "currency": "BS",
                            "amount_bs": Decimal("1100"),
                            "amount_usd": Decimal("25"),
                            "amount_eur": None,
                            "amount_usdt": None,
                            "rate_usd_bs": Decimal("44"),
                            "rate_eur_bs": Decimal("55"),
                            "rate_usdt_bs": Decimal("50"),
                        },
                    ],
                )

            with engine.connect() as conn:
                db = _AsyncSQLiteSessionAdapter(conn)

                with patch("app.crud.vet_today", return_value=target_day):
                    summary = await crud.get_summary(db, self.user_id)

                # Row 1: 1100/55 = 20 EUR, 1100/50 = 22 USDT; Row 2: 10 fallback; Row 3 (amount_bs=0): 15 fallback
                self.assertAlmostEqual(float(summary.total_spent_eur), 45.0, places=4)
                self.assertAlmostEqual(float(summary.total_spent_usdt), 47.0, places=4)
                self.assertAlmostEqual(float(summary.total_this_month_eur), 45.0, places=4)
                self.assertAlmostEqual(float(summary.total_this_month_usdt), 47.0, places=4)
                self.assertAlmostEqual(float(summary.income_total_eur), 20.0, places=4)
                self.assertAlmostEqual(float(summary.income_total_usdt), 22.0, places=4)

                cat_food = next(c for c in summary.by_category if c.category == "Alimentacion")
                self.assertAlmostEqual(float(cat_food.total_eur), 20.0, places=4)
                self.assertAlmostEqual(float(cat_food.total_usdt), 22.0, places=4)

                cat_health = next(c for c in summary.by_category if c.category == "Salud")
                self.assertAlmostEqual(float(cat_health.total_eur), 15.0, places=4)
                self.assertAlmostEqual(float(cat_health.total_usdt), 15.0, places=4)

                range_summary = await crud.get_summary_range(
                    db, self.user_id, date(2026, 6, 1), date(2026, 6, 30)
                )
                self.assertAlmostEqual(float(range_summary.total_eur), 45.0, places=4)
                self.assertAlmostEqual(float(range_summary.total_usdt), 47.0, places=4)
                self.assertAlmostEqual(float(range_summary.income_total_eur), 20.0, places=4)
                self.assertAlmostEqual(float(range_summary.income_total_usdt), 22.0, places=4)

                series = await crud._build_period_series(
                    db, self.user_id, target_day, target_day, "day"
                )
                self.assertEqual(len(series), 1)
                self.assertAlmostEqual(float(series[0].expense_eur), 45.0, places=4)
                self.assertAlmostEqual(float(series[0].expense_usdt), 47.0, places=4)
                self.assertAlmostEqual(float(series[0].income_eur), 20.0, places=4)
                self.assertAlmostEqual(float(series[0].income_usdt), 22.0, places=4)
        finally:
            engine.dispose()

    async def test_recalculate_income_check_computes_missing_eur_and_usdt(self):
        check_id = uuid.uuid4()
        est_id = uuid.uuid4()
        template = models.EstimatedIncome(
            id=est_id,
            user_id=self.user_id,
            name="Salario",
            expected_amount=Decimal("25"),
            currency="USD_BCV",
            category="Salario",
        )
        db_check = models.IncomeCheck(
            id=check_id,
            income_id=est_id,
            month_year="2026-06",
            real_amount=Decimal("1100"),
            currency="BS",
            is_partial=False,
        )
        linked_incomes = [
            models.Income(
                id=uuid.uuid4(),
                user_id=self.user_id,
                amount=Decimal("1100"),
                currency="BS",
                amount_bs=Decimal("1100"),
                amount_usd=Decimal("25"),
                amount_eur=None,
                amount_usdt=None,
                rate_usd_bs=Decimal("44"),
                rate_eur_bs=Decimal("55"),
                rate_usdt_bs=Decimal("50"),
                date=date(2026, 6, 15),
                category="Salario",
                description="Pago 1",
                income_check_id=check_id,
            )
        ]

        mock_res = MagicMock()
        mock_res.scalars.return_value.all.return_value = linked_incomes
        db = AsyncMock()
        db.execute = AsyncMock(return_value=mock_res)

        updated = await crud_incomes._recalculate_or_delete_income_check(
            db, db_check, template=template, delete_if_empty=False
        )

        self.assertIsNotNone(updated)
        self.assertAlmostEqual(float(updated.amount_eur), 20.0, places=4)
        self.assertAlmostEqual(float(updated.amount_usdt), 22.0, places=4)

    async def test_check_income_rejects_duplicate_complete_and_allows_partial_installment(self):
        est_id = uuid.uuid4()
        db_est = models.EstimatedIncome(
            id=est_id,
            user_id=self.user_id,
            name="Quincena",
            expected_amount=Decimal("100"),
            currency="USD_BCV",
            category="Salario",
        )

        # Case 1: existing complete check (is_partial=False) must raise HTTP 409
        complete_check = models.IncomeCheck(
            id=uuid.uuid4(),
            income_id=est_id,
            month_year="2026-06",
            real_amount=Decimal("100"),
            currency="USD_BCV",
            is_partial=False,
        )
        db_dup = AsyncMock()
        db_dup.add = MagicMock()
        mock_existing_complete = MagicMock()
        mock_existing_complete.scalars.return_value.first.return_value = complete_check
        db_dup.execute = AsyncMock(return_value=mock_existing_complete)

        payload = schemas.IncomeCheckCreate(
            month_year="2026-06",
            real_amount=Decimal("50"),
            currency="USD_BCV",
            is_partial=False,
        )

        with patch("app.crud_incomes.get_estimated_income", new_callable=AsyncMock, return_value=db_est):
            with self.assertRaises(HTTPException) as ctx:
                await crud_incomes.check_income(db_dup, est_id, payload, self.user_id)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(
                ctx.exception.detail,
                "Este ingreso estimado ya fue confirmado por completo para este mes",
            )

        # Case 2: existing partial check (is_partial=True) must allow additional installment
        partial_check = models.IncomeCheck(
            id=uuid.uuid4(),
            income_id=est_id,
            month_year="2026-06",
            real_amount=Decimal("50"),
            currency="USD_BCV",
            is_partial=True,
        )
        added = []
        db_partial = AsyncMock()
        db_partial.add = MagicMock(side_effect=lambda obj: added.append(obj))
        db_partial.flush = AsyncMock()
        db_partial.commit = AsyncMock()
        db_partial.refresh = AsyncMock()

        mock_existing_partial = MagicMock()
        mock_existing_partial.scalars.return_value.first.return_value = partial_check
        db_partial.execute = AsyncMock(return_value=mock_existing_partial)

        with (
            patch("app.crud_incomes.get_estimated_income", new_callable=AsyncMock, return_value=db_est),
            patch("app.crud_incomes._recalculate_or_delete_income_check", new_callable=AsyncMock) as mock_recalc,
            patch("app.crud_incomes.resolve_notifications_for_entity", new_callable=AsyncMock),
        ):
            result = await crud_incomes.check_income(db_partial, est_id, payload, self.user_id)
            self.assertIs(result, partial_check)
            self.assertEqual(len([o for o in added if isinstance(o, models.Income)]), 1)
            mock_recalc.assert_awaited_once()
            db_partial.commit.assert_awaited_once()

    async def test_default_dates_use_vet_today(self):
        fake_vet_date = date(2020, 1, 2)
        self.assertNotEqual(fake_vet_date, date.today())

        # 1. create_expense without explicit date
        added_exp = []
        db_exp = AsyncMock()
        db_exp.add = MagicMock(side_effect=lambda obj: added_exp.append(obj))
        db_exp.commit = AsyncMock()
        db_exp.refresh = AsyncMock()

        exp_payload = schemas.ExpenseCreate(
            amount=Decimal("100"),
            description="Cafe",
            category="Alimentacion",
            currency="BS",
        )
        with (
            patch("app.crud.vet_today", return_value=fake_vet_date),
            patch("app.crud.check_and_notify_budget_thresholds", new_callable=AsyncMock),
        ):
            created_exp = await crud.create_expense(db_exp, exp_payload, self.user_id)
        self.assertEqual(created_exp.date, fake_vet_date)

        # 2. create_income without explicit date
        added_inc = []
        db_inc = AsyncMock()
        db_inc.add = MagicMock(side_effect=lambda obj: added_inc.append(obj))
        db_inc.flush = AsyncMock()
        db_inc.commit = AsyncMock()

        inc_payload = schemas.IncomeCreate(
            amount=Decimal("200"),
            description="Bono",
            category="Salario",
            currency="BS",
        )
        with (
            patch("app.crud_incomes.vet_today", return_value=fake_vet_date),
            patch("app.crud_incomes.get_income", new_callable=AsyncMock, return_value=None),
        ):
            created_inc = await crud_incomes.create_income(db_inc, inc_payload, self.user_id)
        self.assertEqual(created_inc.date, fake_vet_date)

        # 3. check_income without explicit payment_date
        est_id = uuid.uuid4()
        db_est = models.EstimatedIncome(
            id=est_id,
            user_id=self.user_id,
            name="Mensualidad",
            expected_amount=Decimal("200"),
            currency="BS",
            category="Salario",
        )
        added_chk = []
        db_chk = AsyncMock()
        db_chk.add = MagicMock(side_effect=lambda obj: added_chk.append(obj))
        db_chk.flush = AsyncMock()
        db_chk.commit = AsyncMock()
        db_chk.refresh = AsyncMock()

        mock_no_check = MagicMock()
        mock_no_check.scalars.return_value.first.return_value = None
        db_chk.execute = AsyncMock(return_value=mock_no_check)

        chk_payload = schemas.IncomeCheckCreate(
            month_year="2020-01",
            real_amount=Decimal("200"),
            currency="BS",
            is_partial=False,
        )
        with (
            patch("app.crud_incomes.vet_today", return_value=fake_vet_date),
            patch("app.crud_incomes.get_estimated_income", new_callable=AsyncMock, return_value=db_est),
            patch("app.crud_incomes._recalculate_or_delete_income_check", new_callable=AsyncMock),
            patch("app.crud_incomes.resolve_notifications_for_entity", new_callable=AsyncMock),
        ):
            await crud_incomes.check_income(db_chk, est_id, chk_payload, self.user_id)

        chk_obj = next(o for o in added_chk if isinstance(o, models.IncomeCheck))
        inc_entry = next(o for o in added_chk if isinstance(o, models.Income))
        self.assertEqual(chk_obj.payment_date, fake_vet_date)
        self.assertEqual(inc_entry.date, fake_vet_date)

        # 4. add_debt_payment without explicit payment_date uses vet_today()
        debt_id = uuid.uuid4()
        db_debt = models.Debt(
            id=debt_id,
            user_id=self.user_id,
            type="owed",
            counterpart="Pedro",
            concept="Prestamo",
            total_amount=Decimal("100"),
            currency="USD_BCV",
            category="Deudas",
            payments=[],
            is_settled=False,
        )
        added_debt_objs = []
        db_debt_sess = AsyncMock()
        db_debt_sess.add = MagicMock(side_effect=lambda obj: added_debt_objs.append(obj))
        db_debt_sess.flush = AsyncMock()
        db_debt_sess.commit = AsyncMock()
        db_debt_sess.expire_all = MagicMock()
        mock_prof_res = MagicMock()
        mock_prof_res.scalars.return_value.first.return_value = models.Profile(
            id=self.user_id, display_name="Test"
        )
        db_debt_sess.execute = AsyncMock(return_value=mock_prof_res)

        pay_payload = schemas.DebtPaymentCreate(
            amount=Decimal("25"),
            currency="USD_BCV",
            register_as_expense=True,
        )
        with (
            patch("app.crud_debts.vet_today", return_value=fake_vet_date),
            patch("app.crud_debts.get_debt", new_callable=AsyncMock, return_value=db_debt),
            patch("app.sharing.get_membership", new_callable=AsyncMock, return_value=None),
            patch("app.sharing.recompute_settlement", new_callable=AsyncMock),
            patch("app.crud_debts.check_and_notify_budget_thresholds", new_callable=AsyncMock) as mock_budget,
        ):
            await crud_debts.add_debt_payment(db_debt_sess, debt_id, self.user_id, pay_payload)

        debt_exp = next(o for o in added_debt_objs if isinstance(o, models.Expense))
        self.assertEqual(debt_exp.date, fake_vet_date)
        mock_budget.assert_awaited_once_with(db_debt_sess, self.user_id, fake_vet_date, allow_notify=True)


if __name__ == "__main__":
    unittest.main()
