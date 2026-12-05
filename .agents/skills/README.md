# Навыки продаж Watson.ai

Четыре навыка установлены в каталог проекта из Anthropic Knowledge Work Plugins на ревизии `93a4bd1e3f6d2fcdb8a826e036fe4a2c2fa006c6`. [Apache 2.0](LICENSE.apache-2.0) · [Исходный каталог](https://github.com/anthropics/knowledge-work-plugins/tree/93a4bd1e3f6d2fcdb8a826e036fe4a2c2fa006c6/sales/skills)

| Сценарий | Поведение в Watson.ai | Навык |
| --- | --- | --- |
| Холодный контакт | Короткое знакомство, подтверждённая польза и один вопрос. В звонке сначала спросить, удобно ли говорить. | [Draft Outreach](draft-outreach/SKILL.md) · [Call Prep](call-prep/SKILL.md) |
| Тёплый контакт | Ответ на последний вопрос с учётом переписки, одно уточнение при нехватке данных. После явного отказа прекратить контакт. | [Call Prep](call-prep/SKILL.md) · [Handle Objection](handle-objection/SKILL.md) |
| Горячий контакт | Сверить известные условия и предложить следующий шаг по оформлению после явного согласия. | [Close Plan](close-plan/SKILL.md) |

Интегратор выбирает сценарий по переписке и передаёт соответствующие инструкции Codex. Подбор источников и проверка цитат выполняются на сервере. [Генерация ответа](../../server/assistant.mjs) · [Стадии разговора](../../server/sales-dialogue.mjs) · [Извлечение фактов](../../server/sales-evidence.mjs)

Watson.ai подгружает собственный навык продаж для первого контакта и ответа на переписку. После подтверждённой оплаты сервер выбирает одно совместимое дополнение из актуального каталога. [Навык продаж Watson.ai](marketing-sales/SKILL.md) · [Подбор дополнения](../../server/sales-addons.mjs)
