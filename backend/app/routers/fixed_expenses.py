from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from typing import List, Optional
from uuid import UUID
from datetime import datetime, date
import logging

from .. import crud_fixed_expenses, crud, schemas, bcv_service, models, sharing
from ..database import get_db
from ..auth import get_current_user

router = APIRouter(
    prefix="/api/fixed-expenses",
    tags=["fixed-expenses"],
)


@router.get("/summary", response_model=schemas.FixedExpenseSummary)
async def read_summary(
    month: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user),
):
    return await crud_fixed_expenses.get_fixed_expenses_summary(db, user_id, month_year=month)


@router.post("/", response_model=schemas.FixedExpenseResponse)
async def create_fixed_expense(
    expense: schemas.FixedExpenseCreate,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    rates = await bcv_service.get_all_rates()
    equivalents = bcv_service.convert_amount(
        amount=expense.amount,
        currency=expense.currency.value if expense.currency else "BS",
        rates=rates,
        manual_rate=expense.manual_rate
    )
    return await crud_fixed_expenses.create_fixed_expense(db=db, expense=expense, user_id=user_id, extra_data=equivalents)


@router.get("/", response_model=List[schemas.FixedExpenseResponse])
async def read_fixed_expenses(
    active_only: bool = False,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    return await crud_fixed_expenses.get_fixed_expenses(db, user_id=user_id, active_only=active_only)


@router.get("/monthly/{month_year}", response_model=List[schemas.FixedExpenseResponse])
async def read_monthly_fixed_expenses(
    month_year: str,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user),
):
    """Get all fixed expenses with their check status for a given month (YYYY-MM)."""
    return await crud_fixed_expenses.get_monthly_fixed_expenses(db, user_id=user_id, month_year=month_year)


@router.get("/{expense_id}", response_model=schemas.FixedExpenseResponse)
async def read_fixed_expense(
    expense_id: UUID,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    db_expense = await crud_fixed_expenses.get_fixed_expense(db, expense_id=expense_id, user_id=user_id)
    if db_expense is None:
        raise HTTPException(status_code=404, detail="Fixed expense not found")
    return db_expense


@router.put("/{expense_id}", response_model=schemas.FixedExpenseResponse)
async def update_fixed_expense(
    expense_id: UUID,
    expense: schemas.FixedExpenseUpdate,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    db_expense = await crud_fixed_expenses.get_fixed_expense(db, expense_id=expense_id, user_id=user_id)
    if not db_expense:
        raise HTTPException(status_code=404, detail="Fixed expense not found")
    
    extra_data = None
    if expense.amount is not None or expense.currency is not None or expense.manual_rate is not None:
        amount = expense.amount if expense.amount is not None else db_expense.amount
        currency = expense.currency.value if hasattr(expense.currency, "value") else (expense.currency if expense.currency is not None else db_expense.currency)
        
        existing_date = db_expense.created_at.date() if getattr(db_expense, "created_at", None) else None
        rates = await bcv_service.resolve_rates_for_update(
            db_expense, target_date=existing_date, existing_date=existing_date, db=db
        )
        eff_manual = bcv_service.resolve_manual_rate_for_update(
            db_expense, currency, expense.manual_rate, date_changed=False
        )
        extra_data = bcv_service.convert_amount(
            amount=amount,
            currency=currency,
            rates=rates,
            manual_rate=eff_manual
        )
    
    return await crud_fixed_expenses.update_fixed_expense(
        db, expense_id=expense_id, expense=expense, user_id=user_id, extra_data=extra_data
    )


@router.delete("/{expense_id}")
async def delete_fixed_expense(
    expense_id: UUID,
    month_year: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    success = await crud_fixed_expenses.delete_fixed_expense(db, expense_id=expense_id, user_id=user_id, month_year=month_year)
    if not success:
        raise HTTPException(status_code=404, detail="Fixed expense not found")
    return {"message": "Fixed expense deleted successfully"}


# ── Check / Uncheck (new payment history system) ─────────────────────

@router.post("/{expense_id}/checks", response_model=schemas.FixedExpenseCheckResponse)
async def check_fixed_expense(
    expense_id: UUID,
    check_data: schemas.FixedExpenseCheckCreate,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user),
):
    """Mark a fixed expense as paid for a given month, optionally creating a real Expense."""
    db_expense = await crud_fixed_expenses.get_fixed_expense(db, expense_id=expense_id, user_id=user_id)
    if not db_expense:
        raise HTTPException(status_code=404, detail="Fixed expense not found")

    # Convert the paid amount
    currency_str = check_data.currency.value if hasattr(check_data.currency, "value") else (check_data.currency or "BS")
    rates = await bcv_service.get_rates_for_date(target_date=check_data.paid_date, db=db)
    rates = await bcv_service.ensure_rates_for_write(
        rates, currency_str, check_data.manual_rate, check_data.paid_date, db=db
    )
    equivalents = bcv_service.convert_amount(
        amount=check_data.paid_amount,
        currency=currency_str,
        rates=rates,
        manual_rate=check_data.manual_rate,
    )

    # 1. Validar primero si ya está marcado como pagado este mes (evita crear gastos huérfanos)
    existing_check = await db.execute(
        select(models.FixedExpenseCheck).filter(
            models.FixedExpenseCheck.fixed_expense_id == expense_id,
            models.FixedExpenseCheck.month_year == check_data.month_year
        )
    )
    if existing_check.scalars().first():
        raise HTTPException(status_code=409, detail="Este gasto fijo ya está marcado como pagado para este mes")

    membership = await sharing.get_membership(db, expense_id, user_id)
    cleaned_category = check_data.category.strip() if check_data.category and check_data.category.strip() else None
    if membership:
        is_owner = (membership[0].owner_id == user_id)
        if cleaned_category:
            membership[1].local_category = cleaned_category
            if is_owner and db_expense.user_id == user_id:
                db_expense.category = cleaned_category
            cat = cleaned_category
        else:
            cat = membership[1].local_category or (db_expense.category if is_owner else None) or "Sin Categoría"
    else:
        cat = cleaned_category or db_expense.category or "Gastos Fijos"
        if cleaned_category and db_expense.user_id == user_id:
            db_expense.category = cleaned_category

    # 2. Si se solicita, crear el gasto real en el dashboard
    created_expense_id = None
    if check_data.create_expense:
        from app.time_utils import vet_today
        expense_create = schemas.ExpenseCreate(
            amount=check_data.paid_amount,
            description=f"Gasto fijo: {db_expense.name}",
            category=cat,
            date=check_data.paid_date or vet_today(),
            currency=check_data.currency or schemas.CurrencyType.BS,
        )
        db_real_expense = await crud.create_expense(
            db=db, expense=expense_create, user_id=user_id, extra_data=equivalents
        )
        created_expense_id = db_real_expense.id

    check_data_for_crud = check_data.model_copy(update={"category": None})
    check_data_for_crud.__pydantic_fields_set__.discard("category")

    try:
        return await crud_fixed_expenses.check_fixed_expense(
            db, fixed_expense_id=expense_id, check_data=check_data_for_crud,
            extra_data=equivalents, expense_id=created_expense_id,
            user_id=user_id
        )
    except Exception as e:
        # Compensacion atomica: si el cheque falla, revertir sesion y purgar inmediatamente el gasto creado
        try:
            await db.rollback()
        except Exception:
            logging.getLogger(__name__).exception(
                "Error rolling back session after failed check_fixed_expense for %s",
                expense_id,
            )
        if created_expense_id:
            try:
                exp_to_del = await db.get(models.Expense, created_expense_id)
                if exp_to_del:
                    await db.delete(exp_to_del)
                    await db.commit()
            except Exception:
                logging.getLogger(__name__).exception(
                    "Error cleaning up orphan expense %s after failed check_fixed_expense",
                    created_expense_id,
                )
        if "unique" in str(e).lower() or "duplicate" in str(e).lower():
            raise HTTPException(status_code=409, detail="Este gasto fijo ya está marcado como pagado para este mes")
        raise


@router.delete("/{expense_id}/checks/{month_year}")
async def uncheck_fixed_expense(
    expense_id: UUID,
    month_year: str,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user),
):
    """Remove the paid mark for a fixed expense for a given month. Also deletes the linked Expense if one was created."""
    db_expense = await crud_fixed_expenses.get_fixed_expense(db, expense_id=expense_id, user_id=user_id)
    if not db_expense:
        raise HTTPException(status_code=404, detail="Fixed expense not found")

    success, linked_expense_id = await crud_fixed_expenses.uncheck_fixed_expense(
        db, fixed_expense_id=expense_id, month_year=month_year, user_id=user_id
    )

    if not success:
        raise HTTPException(status_code=404, detail="No check found for this month")

    # Also delete the linked real expense if one was created
    if linked_expense_id:
        await crud.delete_expense(db, expense_id=linked_expense_id, user_id=user_id)

    return {"message": "Check removed successfully"}


@router.put("/checks/{check_id}", response_model=schemas.FixedExpenseCheckResponse)
async def update_fixed_expense_check(
    check_id: UUID,
    check_update: schemas.FixedExpenseCheckUpdate,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user),
):
    """Update a fixed expense check (amount, currency, notes, etc.)."""
    equivalents = None
    updated = await crud_fixed_expenses.update_fixed_expense_check(
        db, check_id=check_id, check_update=check_update, user_id=user_id, extra_data=equivalents
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Check not found")
    return updated


# ── Legacy mark-paid endpoint (kept for backward compat) ─────────────

@router.post("/{expense_id}/mark-paid", response_model=schemas.FixedExpenseResponse)
async def mark_fixed_expense_paid(
    expense_id: UUID,
    paid: bool = True,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user)
):
    db_expense = await crud_fixed_expenses.get_fixed_expense(db, expense_id=expense_id, user_id=user_id)
    if not db_expense:
        raise HTTPException(status_code=404, detail="Fixed expense not found")
    
    current_month = datetime.now().strftime("%Y-%m")
    
    if paid:
        db_expense.last_paid_month = current_month
    else:
        db_expense.last_paid_month = None
        
    await db.commit()
    await db.refresh(db_expense)
    return db_expense
