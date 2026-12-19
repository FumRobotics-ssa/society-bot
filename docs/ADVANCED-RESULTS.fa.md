# وضعیت انتشار نسخهٔ پیشرفته

شاخهٔ product/advanced نقطهٔ تجمع تغییرات آزموده‌شده است. خروجی مستقل هر مرحله در شاخهٔ زیر قابل بررسی است.

| مرحله | خروجی | گزارش و شاخه |
|---|---|---|
| ۱ | انتشار صفحهٔ عمومی رویداد | [راهنما](PUBLIC-EVENT-RESULTS.fa.md) |
| ۲ | نقش مدیر رویداد و مسئول پذیرش با دسترسی مدت‌دار | [راهنما](EVENT-ACCESS.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/02-event-access) |
| ۲ | نصب مستقل انجمن با پورت، دامنه، هویت و پایگاه داده جدا | [راهنما](ASSOCIATION-SETUP.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/02b-association-setup) |
| ۳ | تقویم و یادآوری اختیاری | [راهنما](REGISTRATION-ADVANCED.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/03-registration) |
| ۳ | پرسش‌های ثبت‌نام و پاسخ وابسته به سفارش | [راهنما](REGISTRATION-FORMS.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/03b-registration-form) |
| ۳ | ثبت‌نام وب با ورود تلگرام و موتور رزرو واحد | [راهنما](WEB-REGISTRATION.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/03c-web-registration) |
| ۴ | گواهی حضور و استعلام و ابطال | [راهنما](CERTIFICATES.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/04-certificates) |
| ۴ | فراخوان، پرونده اختیاری PDF و بررسی مجاز | [راهنما](APPLICATIONS.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/04b-applications) |
| ۵ | استرداد دستی و لغو سفارش پس از تطبیق مالی | [راهنما](REFUNDS-ADVANCED.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/05-refunds) |
| ۶ | فهرست انتظار و پیشنهاد ظرفیت مدت‌دار | [راهنما](WAITLIST.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/06-waitlist) |
| ۶ | پذیرش چنددرگاهی و تطبیق آفلاین | [راهنما](GATES-OFFLINE.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/06b-gates-offline) |
| ۶ | فهرست انتظار پولی و تیمی | [راهنما](WAITLIST-PAID-TEAM.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/06c-waitlist-paid) |
| ۷ | پشتیبان خصوصی و بازیابی داده مراحل پیشرفته | [راهنما](ADVANCED-RECOVERY.fa.md) · [شاخه](https://github.com/FumRobotics-ssa/society-bot/tree/advanced/07-recovery) |

ورود وب در این نسخه با همان حساب تلگرام انجام می‌شود. درگاه آنلاین هنوز وابسته به انتخاب ارائه‌دهنده و محیط آزمایشی است و پرداخت دستی مسیر عملیاتی فعلی است. آزمون با بات واقعی، دامنه مستقل و دستگاه‌های پذیرش در محل رویداد نیازمند امکانات اجرای بیرونی است.

## نتیجهٔ آزمون نهایی

| آزمون | نتیجه |
|---|---|
| مجموعه تست‌های محلی Node 22 | ۱۲۱ موفق، صفر شکست و صفر آزمون ردشده |
| مهاجرت محلی Cloudflare D1 | تمام ۳۲ مهاجرت تا 0032 موفق |
| مرورگر Edge، عرض ۳۶۰ پیکسل | لینک ورود وب، فرم پویا، صدور بلیت و حفظ پاسخ موفق |
| قطع و وصل شبکه در Edge | باز شدن مجدد صفحه در وضعیت آفلاین، حفظ اسکن و تشخیص تعارض پس از اتصال موفق |
| بازیابی داده خصوصی | بازیابی از JSON روی مقصد مستقل همراه با فرم، گواهی، فراخوان و اسکن موفق |

اجرای GitHub Actions برای مراحل دارای گردش‌کار پیشرفته نیز موفق بود.

- [پذیرش چنددرگاهی](https://github.com/FumRobotics-ssa/society-bot/actions/runs/50497674386)
- [بازیابی](https://github.com/FumRobotics-ssa/society-bot/actions/runs/50497880010)
- [راه‌اندازی انجمن](https://github.com/FumRobotics-ssa/society-bot/actions/runs/50498227305)
- [فهرست انتظار و آزمون نسخهٔ تجمیعی](https://github.com/FumRobotics-ssa/society-bot/actions/runs/50498574120)
