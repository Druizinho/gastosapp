import sys
import signal
import uuid
import time
import asyncio
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from decimal import Decimal
from datetime import date, datetime, timezone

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

# Add backend directory to sys.path
backend_dir = Path(__file__).resolve().parent.parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from fastapi import HTTPException
from app import bcv_service, crud_fixed_expenses, models, schemas
from app.routers import fixed_expenses as fixed_expenses_router


class TestRatesHardeningAndRollback(unittest.IsolatedAsyncioTestCase):
    """Unit tests for BCV rates hardening, write guards, VET month defaults, and rollback cleanup."""

    def _setupAsyncioRunner(self):
        assert self._asyncioRunner is None, "asyncio runner is already initialized"
        self._asyncioRunner = asyncio.Runner(debug=True, loop_factory=self.loop_factory)

    def setUp(self):
        bcv_service.rates_cache.clear()
        bcv_service.historical_rates_cache.clear()
        bcv_service._last_valid_rates = {
            "usd_bs": None,
            "eur_bs": None,
            "usdt_bs": None,
        }
        if hasattr(bcv_service, "_last_partial_refresh_at"):
            bcv_service._last_partial_refresh_at = 0.0
        if hasattr(bcv_service, "_bg_refresh_task"):
            bcv_service._bg_refresh_task = None

    def tearDown(self):
        bcv_service.rates_cache.clear()
        bcv_service.historical_rates_cache.clear()
        bcv_service._last_valid_rates = {
            "usd_bs": None,
            "eur_bs": None,
            "usdt_bs": None,
        }
        if hasattr(bcv_service, "_last_partial_refresh_at"):
            bcv_service._last_partial_refresh_at = 0.0
        if hasattr(bcv_service, "_bg_refresh_task"):
            bcv_service._bg_refresh_task = None

    # 1a. _refresh_rates_locked partial outage preserves _last_valid_rates["usd_bs"] and does not poison cache
    async def test_refresh_rates_locked_partial_outage_does_not_poison_cache_or_overwrite_usd(self):
        bcv_service._last_valid_rates = {
            "usd_bs": Decimal("50.0000"),
            "eur_bs": Decimal("55.0000"),
            "usdt_bs": None,
        }
        mock_db = AsyncMock()

        with patch("app.bcv_service.get_bcv_rates", AsyncMock(return_value=(None, None))), \
             patch("app.bcv_service.get_binance_rate", AsyncMock(return_value=Decimal("70.0000"))):
            rates = await bcv_service._refresh_rates_locked(db=mock_db)

        self.assertNotIn("rates", bcv_service.rates_cache)
        self.assertEqual(bcv_service._last_valid_rates["usd_bs"], Decimal("50.0000"))
        self.assertEqual(bcv_service._last_valid_rates["eur_bs"], Decimal("55.0000"))
        self.assertEqual(bcv_service._last_valid_rates["usdt_bs"], Decimal("70.0000"))
        self.assertEqual(rates["usd_bs"], Decimal("50.0000"))
        self.assertEqual(rates["usdt_bs"], Decimal("70.0000"))

    # 1b. _refresh_rates_locked cold-start partial outage falls back to DailyRate and does not poison cache
    async def test_refresh_rates_locked_cold_start_queries_daily_rate_without_poisoning_cache(self):
        mock_row = MagicMock()
        mock_row.usd_bs = Decimal("48.5000")
        mock_row.eur_bs = Decimal("52.0000")
        mock_row.usdt_bs = Decimal("60.0000")

        mock_res = MagicMock()
        mock_res.scalars.return_value.first.return_value = mock_row
        mock_db = AsyncMock()
        mock_db.execute.return_value = mock_res

        with patch("app.bcv_service.get_bcv_rates", AsyncMock(return_value=(None, None))), \
             patch("app.bcv_service.get_binance_rate", AsyncMock(return_value=Decimal("70.0000"))):
            rates = await bcv_service._refresh_rates_locked(db=mock_db)

        mock_db.execute.assert_awaited_once()
        self.assertNotIn("rates", bcv_service.rates_cache)
        self.assertEqual(rates["usd_bs"], Decimal("48.5000"))
        self.assertEqual(rates["eur_bs"], Decimal("52.0000"))
        self.assertEqual(rates["usdt_bs"], Decimal("70.0000"))

    # 1c. _refresh_rates_locked caches when both live usd_bs and usdt_bs succeed
    async def test_refresh_rates_locked_caches_when_both_live_rates_present(self):
        mock_db = AsyncMock()

        with patch("app.bcv_service.get_bcv_rates", AsyncMock(return_value=(Decimal("51.0"), Decimal("56.0")))), \
             patch("app.bcv_service.get_binance_rate", AsyncMock(return_value=Decimal("71.0"))):
            rates = await bcv_service._refresh_rates_locked(db=mock_db)

        self.assertIn("rates", bcv_service.rates_cache)
        self.assertEqual(bcv_service.rates_cache["rates"]["usd_bs"], Decimal("51.0"))
        self.assertEqual(bcv_service.rates_cache["rates"]["usdt_bs"], Decimal("71.0"))
        self.assertEqual(rates["eur_bs"], Decimal("56.0"))
        mock_db.execute.assert_not_awaited()

    # 1d. _trigger_background_rates_update respects lock and 60s partial cooldown
    async def test_trigger_background_rates_update_respects_cooldown_and_lock(self):
        mock_db = AsyncMock()
        with patch("app.bcv_service.get_bcv_rates", AsyncMock(return_value=(Decimal("51.0"), Decimal("56.0")))), \
             patch("app.bcv_service.get_binance_rate", AsyncMock(return_value=None)):
            await bcv_service._refresh_rates_locked(db=mock_db)

        self.assertNotIn("rates", bcv_service.rates_cache)

        mock_loop = MagicMock()
        mock_loop.is_running.return_value = True
        with patch("asyncio.get_running_loop", return_value=mock_loop):
            bcv_service._trigger_background_rates_update(db=mock_db)
            mock_loop.create_task.assert_not_called()

        # Expire cooldown, then verify lock prevents spawning
        bcv_service._last_partial_refresh_at = time.monotonic() - 120.0
        async with bcv_service._rates_lock:
            with patch("asyncio.get_running_loop", return_value=mock_loop):
                bcv_service._trigger_background_rates_update(db=mock_db)
                mock_loop.create_task.assert_not_called()

    # 2a. resolve_rates_for_update with target_currency backfills missing slots only
    async def test_resolve_rates_for_update_backfills_missing_slots_for_target_currency(self):
        rec_date = date(2026, 3, 15)
        existing_record = MagicMock()
        existing_record.currency = "EUR_BCV"
        existing_record.rate_usd_bs = None
        existing_record.rate_eur_bs = Decimal("55.0000")
        existing_record.rate_usdt_bs = None

        fallback_rates = {
            "usd_bs": Decimal("50.0000"),
            "eur_bs": Decimal("60.0000"),
            "usdt_bs": Decimal("65.0000"),
            "rate_date": rec_date,
            "is_historical": True,
        }

        with patch("app.bcv_service.get_rates_for_date", AsyncMock(return_value=fallback_rates)) as mock_get:
            rates = await bcv_service.resolve_rates_for_update(
                existing_record=existing_record,
                target_date=rec_date,
                existing_date=rec_date,
                db=None,
                target_currency="BS",
            )
            mock_get.assert_awaited_once_with(rec_date, db=None)
            self.assertEqual(rates["usd_bs"], Decimal("50.0000"))
            self.assertEqual(rates["eur_bs"], Decimal("55.0000"))
            self.assertEqual(rates["usdt_bs"], Decimal("65.0000"))

    # 2b. resolve_rates_for_update with target_currency=None preserves snapshot immutability
    async def test_resolve_rates_for_update_without_target_currency_keeps_none(self):
        rec_date = date(2026, 3, 15)
        existing_record = MagicMock()
        existing_record.currency = "EUR_BCV"
        existing_record.rate_usd_bs = None
        existing_record.rate_eur_bs = Decimal("55.0000")
        existing_record.rate_usdt_bs = None

        with patch("app.bcv_service.get_rates_for_date", AsyncMock()) as mock_get:
            rates = await bcv_service.resolve_rates_for_update(
                existing_record=existing_record,
                target_date=rec_date,
                existing_date=rec_date,
                db=None,
                target_currency=None,
            )
            mock_get.assert_not_awaited()
            self.assertIsNone(rates["usd_bs"])
            self.assertEqual(rates["eur_bs"], Decimal("55.0000"))
            self.assertIsNone(rates["usdt_bs"])

    # 3a. ensure_rates_for_write falls back to prior DailyRate when target_date=None -> vet_today()
    async def test_ensure_rates_for_write_falls_back_to_prior_daily_rate_when_date_is_none(self):
        mock_row = MagicMock()
        mock_row.fecha = date(2026, 4, 1)
        mock_row.usd_bs = Decimal("47.2500")
        mock_row.eur_bs = Decimal("51.0000")
        mock_row.usdt_bs = Decimal("54.0000")

        mock_res = MagicMock()
        mock_res.scalars.return_value.first.return_value = mock_row
        mock_db = AsyncMock()
        mock_db.execute.return_value = mock_res

        initial_rates = {
            "usd_bs": None,
            "eur_bs": Decimal("55.0000"),
            "usdt_bs": None,
        }

        with patch("app.bcv_service.vet_today", return_value=date(2026, 4, 10)) as mock_vet_today:
            resolved = await bcv_service.ensure_rates_for_write(
                rates=initial_rates,
                currency="BS",
                manual_rate=None,
                target_date=None,
                db=mock_db,
            )

        mock_vet_today.assert_called_once()
        mock_db.execute.assert_awaited_once()
        self.assertEqual(resolved["usd_bs"], Decimal("47.2500"))
        self.assertEqual(resolved["eur_bs"], Decimal("55.0000"))
        self.assertEqual(resolved["usdt_bs"], Decimal("54.0000"))
        # Original dict must not be mutated
        self.assertIsNone(initial_rates["usd_bs"])

    # 3b. ensure_rates_for_write raises HTTP 422 when no rate exists and manual_rate is None
    async def test_ensure_rates_for_write_raises_422_when_no_rate_exists(self):
        mock_res = MagicMock()
        mock_res.scalars.return_value.first.return_value = None
        mock_db = AsyncMock()
        mock_db.execute.return_value = mock_res

        with patch("app.bcv_service.get_all_rates", AsyncMock(return_value={"usd_bs": None, "eur_bs": None, "usdt_bs": None})):
            with self.assertRaises(HTTPException) as ctx:
                await bcv_service.ensure_rates_for_write(
                    rates={"usd_bs": None, "eur_bs": None, "usdt_bs": None},
                    currency="BS",
                    manual_rate=None,
                    target_date=date(2024, 1, 1),
                    db=mock_db,
                )

        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(
            ctx.exception.detail,
            "No hay tasa BCV disponible para esta fecha. Ingresa una tasa manual.",
        )

    # 3c. ensure_rates_for_write accepts legacy usd_bcv and manual_rate without DB query
    async def test_ensure_rates_for_write_accepts_legacy_usd_bcv_and_manual_rate(self):
        mock_db = AsyncMock()

        legacy_rates = {"usd_bcv": Decimal("42.0000")}
        res_legacy = await bcv_service.ensure_rates_for_write(
            rates=legacy_rates,
            currency="USD_BCV",
            manual_rate=None,
            target_date=date(2026, 4, 1),
            db=mock_db,
        )
        self.assertIs(res_legacy, legacy_rates)
        mock_db.execute.assert_not_awaited()

        empty_rates = {"usd_bs": None}
        res_manual = await bcv_service.ensure_rates_for_write(
            rates=empty_rates,
            currency="BS",
            manual_rate=Decimal("60.0000"),
            target_date=date(2026, 4, 1),
            db=mock_db,
        )
        self.assertIs(res_manual, empty_rates)
        mock_db.execute.assert_not_awaited()

    # 4. check_fixed_expense router rollback happens BEFORE orphan Expense lookup/delete/commit
    async def test_check_fixed_expense_router_calls_rollback_before_orphan_cleanup(self):
        expense_id = uuid.uuid4()
        user_id = uuid.uuid4()
        created_expense_id = uuid.uuid4()

        db_fixed_exp = MagicMock()
        db_fixed_exp.id = expense_id
        db_fixed_exp.user_id = user_id
        db_fixed_exp.name = "Internet"
        db_fixed_exp.category = "Servicios"

        created_real_expense = MagicMock()
        created_real_expense.id = created_expense_id

        orphan_expense = MagicMock()
        orphan_expense.id = created_expense_id

        call_order = []

        mock_db = AsyncMock()
        existing_check_res = MagicMock()
        existing_check_res.scalars.return_value.first.return_value = None
        mock_db.execute.return_value = existing_check_res

        async def _rollback():
            call_order.append("rollback")

        async def _get(model_cls, obj_id):
            call_order.append(("get", model_cls, obj_id))
            return orphan_expense

        async def _delete(obj):
            call_order.append(("delete", obj))

        async def _commit():
            call_order.append("commit")

        mock_db.rollback.side_effect = _rollback
        mock_db.get.side_effect = _get
        mock_db.delete.side_effect = _delete
        mock_db.commit.side_effect = _commit

        check_payload = schemas.FixedExpenseCheckCreate(
            month_year="2026-04",
            paid_amount=Decimal("100.00"),
            currency=schemas.CurrencyType.BS,
            paid_date=date(2026, 4, 15),
            create_expense=True,
        )

        rates_dict = {
            "usd_bs": Decimal("50.0000"),
            "eur_bs": Decimal("55.0000"),
            "usdt_bs": Decimal("60.0000"),
        }

        with patch("app.crud_fixed_expenses.get_fixed_expense", AsyncMock(return_value=db_fixed_exp)), \
             patch("app.bcv_service.get_rates_for_date", AsyncMock(return_value=rates_dict)), \
             patch("app.bcv_service.ensure_rates_for_write", AsyncMock(return_value=rates_dict)) as mock_ensure, \
             patch("app.sharing.get_membership", AsyncMock(return_value=None)), \
             patch("app.crud.create_expense", AsyncMock(return_value=created_real_expense)), \
             patch(
                 "app.crud_fixed_expenses.check_fixed_expense",
                 AsyncMock(side_effect=Exception("duplicate key value violates unique constraint")),
             ):
            with self.assertRaises(HTTPException) as ctx:
                await fixed_expenses_router.check_fixed_expense(
                    expense_id=expense_id,
                    check_data=check_payload,
                    db=mock_db,
                    user_id=user_id,
                )

        self.assertEqual(ctx.exception.status_code, 409)
        mock_ensure.assert_awaited_once_with(
            rates_dict, "BS", None, date(2026, 4, 15), db=mock_db
        )
        self.assertEqual(
            call_order,
            [
                "rollback",
                ("get", models.Expense, created_expense_id),
                ("delete", orphan_expense),
                "commit",
            ],
        )

    # 5. crud_fixed_expenses uses vet_today() for default month_year and passes target_currency on check update
    async def test_crud_fixed_expenses_vet_today_and_target_currency(self):
        check_id = uuid.uuid4()
        fe_id = uuid.uuid4()
        user_id = uuid.uuid4()

        check_rec = MagicMock()
        check_rec.id = check_id
        check_rec.fixed_expense_id = fe_id
        check_rec.paid_amount = Decimal("50.00")
        check_rec.currency = "EUR_BCV"
        check_rec.paid_date = date(2026, 4, 10)
        check_rec.paid_by_user_id = user_id
        check_rec.expense_id = None
        check_rec.rate_usd_bs = None
        check_rec.rate_eur_bs = Decimal("55.0000")
        check_rec.rate_usdt_bs = None

        mock_res = MagicMock()
        mock_res.scalars.return_value.first.return_value = check_rec
        mock_db = AsyncMock()
        mock_db.execute.return_value = mock_res

        resolved_rates = {
            "usd_bs": Decimal("50.0000"),
            "eur_bs": Decimal("55.0000"),
            "usdt_bs": Decimal("60.0000"),
        }

        with patch("app.sharing.get_membership", AsyncMock(return_value=None)), \
             patch("app.bcv_service.resolve_rates_for_update", AsyncMock(return_value=resolved_rates)) as mock_resolve:
            await crud_fixed_expenses.update_fixed_expense_check(
                db=mock_db,
                check_id=check_id,
                user_id=user_id,
                check_update=schemas.FixedExpenseCheckUpdate(currency=schemas.CurrencyType.BS),
            )

        mock_resolve.assert_awaited_once_with(
            check_rec,
            target_date=date(2026, 4, 10),
            existing_date=date(2026, 4, 10),
            db=mock_db,
            target_currency="BS",
        )

        # Verify get_fixed_expenses_summary uses vet_today() when month_year is None
        mock_db_sum = AsyncMock()
        count_res = MagicMock()
        count_res.scalar.return_value = 0
        paid_res = MagicMock()
        paid_res.scalar.return_value = 0
        sum_res = MagicMock()
        sum_res.first.return_value = (Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0"))
        mock_db_sum.execute.side_effect = [count_res, paid_res, sum_res]

        with patch("app.crud_fixed_expenses.vet_today", return_value=date(2026, 3, 31)) as mock_vet:
            summary = await crud_fixed_expenses.get_fixed_expenses_summary(
                db=mock_db_sum,
                user_id=user_id,
                month_year=None,
            )
            mock_vet.assert_called_once()
            self.assertEqual(summary.total_active, 0)

        # Verify delete_fixed_expense uses vet_today() when month_year is None
        mock_db_del = AsyncMock()
        fe_del = MagicMock()
        fe_del.id = fe_id
        fe_del.checks = []
        with patch("app.crud_fixed_expenses.get_fixed_expense", AsyncMock(return_value=fe_del)), \
             patch("app.crud_fixed_expenses.resolve_notifications_for_entity", AsyncMock()), \
             patch("app.sharing.get_membership", AsyncMock(return_value=None)), \
             patch("app.crud_fixed_expenses.vet_today", return_value=date(2026, 3, 31)) as mock_vet_del:
            deleted = await crud_fixed_expenses.delete_fixed_expense(
                db=mock_db_del,
                expense_id=fe_id,
                user_id=user_id,
                month_year=None,
            )
            self.assertTrue(deleted)
            mock_vet_del.assert_called_once()

    # 3d. ensure_rates_for_write falls back to earliest DailyRate when no prior row exists, syncing legacy usd_bcv
    async def test_ensure_rates_for_write_earliest_daily_rate_and_legacy_sync(self):
        earliest_row = MagicMock()
        earliest_row.fecha = date(2025, 1, 2)
        earliest_row.usd_bs = Decimal("52.1000")
        earliest_row.eur_bs = Decimal("54.0000")
        earliest_row.usdt_bs = None

        prior_res = MagicMock()
        prior_res.scalars.return_value.first.return_value = None
        earliest_res = MagicMock()
        earliest_res.scalars.return_value.first.return_value = earliest_row

        mock_db = AsyncMock()
        mock_db.execute.side_effect = [prior_res, earliest_res]

        resolved = await bcv_service.ensure_rates_for_write(
            rates={"usd_bs": None, "usd_bcv": None, "eur_bs": None},
            currency="USD",
            manual_rate=None,
            target_date=date(2024, 6, 1),
            db=mock_db,
        )

        self.assertEqual(mock_db.execute.await_count, 2)
        self.assertEqual(resolved["usd_bs"], Decimal("52.1000"))
        self.assertEqual(resolved["usd_bcv"], Decimal("52.1000"))
        self.assertEqual(resolved["eur_bs"], Decimal("54.0000"))

    # 6. update_fixed_expense_check calls ensure_rates_for_write and blocks 0.00 write when usd_bs is missing
    async def test_update_fixed_expense_check_calls_ensure_rates_for_write(self):
        check_id = uuid.uuid4()
        fe_id = uuid.uuid4()
        user_id = uuid.uuid4()
        new_date = date(2024, 1, 15)

        check_rec = MagicMock()
        check_rec.id = check_id
        check_rec.fixed_expense_id = fe_id
        check_rec.paid_amount = Decimal("100.00")
        check_rec.currency = "EUR_BCV"
        check_rec.paid_date = date(2026, 4, 10)
        check_rec.paid_by_user_id = user_id
        check_rec.expense_id = uuid.uuid4()
        check_rec.rate_usd_bs = None
        check_rec.rate_eur_bs = Decimal("55.0000")
        check_rec.rate_usdt_bs = None

        mock_res = MagicMock()
        mock_res.scalars.return_value.first.return_value = check_rec
        mock_db = AsyncMock()
        mock_db.execute.return_value = mock_res

        empty_resolved = {
            "usd_bs": None,
            "eur_bs": None,
            "usdt_bs": None,
        }

        with patch("app.sharing.get_membership", AsyncMock(return_value=None)), \
             patch("app.bcv_service.resolve_rates_for_update", AsyncMock(return_value=empty_resolved)), \
             patch(
                 "app.bcv_service.ensure_rates_for_write",
                 AsyncMock(side_effect=HTTPException(status_code=422, detail="No hay tasa BCV disponible para esta fecha. Ingresa una tasa manual.")),
             ) as mock_ensure:
            with self.assertRaises(HTTPException) as ctx:
                await crud_fixed_expenses.update_fixed_expense_check(
                    db=mock_db,
                    check_id=check_id,
                    user_id=user_id,
                    check_update=schemas.FixedExpenseCheckUpdate(
                        currency=schemas.CurrencyType.BS,
                        paid_date=new_date,
                    ),
                )

        self.assertEqual(ctx.exception.status_code, 422)
        mock_ensure.assert_awaited_once_with(
            empty_resolved, "BS", None, new_date, db=mock_db
        )
        mock_db.commit.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
