/* Интервальные повторения SM-2 (требование 9). Параметры — допущение из спецификации:
   новая карточка: «хорошо» → 1 день, «легко» → 4 дня;
   «хорошо»: интервал × ease; «трудно»: × 1,2 и ease −0,15; «снова»: 1 день, lapses +1, ease −0,2;
   «легко»: × ease × 1,3 и ease +0,15. Ease не ниже 1,3.
   Функция чистая: считает только числа. Когда карточка станет «должна», решает база
   (apply_review ставит начало учебного дня), а повторный показ «снова» в этой же сессии — приложение. */
(function (root) {
  "use strict";
  const L = (root.LingoCore = root.LingoCore || {});

  const AGAIN = 1, HARD = 2, GOOD = 3, EASY = 4;
  const MIN_EASE = 1.3;
  const round2 = x => Math.round(x * 100) / 100;

  /* card: { state, interval_days, ease, reps, lapses }; rating: 1..4 */
  function next(card, rating) {
    if (![AGAIN, HARD, GOOD, EASY].includes(rating)) throw new Error("rating must be 1..4");
    const isNew = card.state === "new";
    const prev = Math.max(0, card.interval_days | 0);
    let ease = Number(card.ease);
    let interval, state = "review", reps = card.reps | 0, lapses = card.lapses | 0;

    if (rating === AGAIN) {
      interval = 1; ease -= 0.2; lapses += 1; reps = 0; state = "learning";
    } else if (rating === HARD) {
      interval = isNew ? 1 : Math.max(1, Math.round(prev * 1.2));
      ease -= 0.15; reps += 1;
    } else if (rating === GOOD) {
      interval = isNew ? 1 : Math.max(prev + 1, Math.round(prev * ease));
      reps += 1;
    } else {
      interval = isNew ? 4 : Math.max(prev + 1, Math.round(prev * ease * 1.3));
      ease += 0.15; reps += 1;
    }
    ease = round2(Math.max(MIN_EASE, ease));
    return { state, interval_days: interval, ease, reps, lapses };
  }

  L.sm2 = { next, AGAIN, HARD, GOOD, EASY, MIN_EASE };
  if (typeof module !== "undefined" && module.exports) module.exports = L.sm2;
})(typeof window !== "undefined" ? window : globalThis);
