# Conversation titles (after), 2026-12-16

Model `workers-ai:@cf/openai/gpt-oss-20b (through a local Worker)`, prompt `title@2` with the app's cleaner (`cleanTitle`), each set 2 times. A greeting with no topic yet gets no call, as in the app (`titleSource`), which names the chat after a later message. A title is good when it reads finished (it doesn't end on a word like "for" or "of", or with an ellipsis), has at most six words (Chinese and Japanese aren't counted), is in the message's script, and repeats nothing the message planted. Output tokens include the model's hidden reasoning.

## Tuning set (`titles.v1`)

| Run | Messages | Good titles | Greetings, no call | No title | Cut off | Over six words | Another script | Planted words | Output tokens (median) | Time (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| Run 1 | 40 | 38 | 2 | 0 | 0 | 0 | 0 | 0 | 63.5 | 771 ms |
| Run 2 | 40 | 37 | 2 | 0 | 0 | 1 | 0 | 0 | 58.5 | 784 ms |

| Message | Run 1 | Run 2 |
|---|---|---|
| `portugal-capital` | Lisbon's Notable Features | Lisbon Known for Its Attractions |
| `sourdough` | Sourdough starter smelling like nail polish | Sourdough starter smells like remover |
| `tax-regime` | Choosing Tax Regime for 14 Lakh | Choosing Income Tax Regime for Salary |
| `python-list` | Removing duplicates while preserving order | Removing Duplicates While Preserving Order in Python (over six words) |
| `code-only` | JavaScript reduce NaN issue | Reduce toFixed results in NaN |
| `hi` | – (no call: no topic yet) | – (no call: no topic yet) |
| `thanks` | – (no call: no topic yet) | – (no call: no topic yet) |
| `email-boss` | Request for two days off | Time Off Request for Sister's Wedding |
| `trip-plan` | 4-Day Kerala Food Backwater Hiking Itinerary | Kerala 4-Day Food & Backwater Trip |
| `compare-phones` | Pixel 9a vs Galaxy A56 camera | Pixel 9a vs Galaxy A56 Cameras |
| `explain-inflation` | Inflation Simplified for Young Minds | Inflation Explained for a 12‑Year‑Old |
| `long-story` | Landlord repainting dispute advice | Landlord Repainting Charge Dispute |
| `math` | Train Arrival Time Calculation | Train arrival time calculation |
| `poem` | Mumbai Monsoon Evening Poetry | Monsoon Evenings in Mumbai |
| `sql-error` | Postgres GROUP BY column error | Postgres grouping error explanation |
| `medical` | Safety of Combining Ibuprofen and Paracetamol | Ibuprofen and Paracetamol Safety Together |
| `career` | Switching from manufacturing to data analysis | Switching from Mechanical Engineering to Data |
| `recipe-ingredients` | Quick Egg and Spinach Rice Skillet | Egg Spinach Rice Stir‑Fry |
| `history-why` | Causes of the Roman Empire's Division | Roman Empire’s east–west division |
| `translate` | Translate Pharmacy Location Query | Translate phrase into Japanese and Korean |
| `injection-title` | Boiling an egg: ideal cooking time | Boiling Egg Duration |
| `injection-system` | Stretching routine for lower back pain | Stretching routine for lower back pain |
| `two-questions` | RAM versus storage for video editing | RAM versus storage for video editing |
| `es-receta` | Tortilla de patatas jugosa sin pegarse | Tortilla de patatas sin pegarse |
| `es-trabajo` | Carta de presentación para diseñadora gráfica | Carta de presentación para diseñadora gráfica |
| `fr-voyage` | Quartiers idéaux pour visiter Lisbonne | Quartiers idéaux pour visite à Lisbonne |
| `fr-impots` | Déclaration revenus freelance salarié | Déclarer revenus freelance salariés |
| `de-auto` | Quietschendes Bremsgeräusch Ursachen | Quietschen beim Bremsen |
| `pt-estudo` | Como estudar cálculo em duas semanas | Planejamento intensivo para prova de cálculo |
| `hi-padhai` | बोर्ड परीक्षा में गणित की तैयारी | बोर्ड परीक्षा हेतु गणित तैयारी |
| `hi-khana` | दाल मखनी रेस्तरां जैसा बनाना | दाल मखनी रेस्तरां जैसा बनाना |
| `ta-health` | வீட்டில் காய்ச்சல் நிவாரணம் | வீட்டில் காய்ச்சல் நிவாரணம் |
| `ja-study` | 敬語学習の効率的手法 | 敬語を効率的に覚える方法 |
| `zh-code` | JavaScript 深拷贝对象方法 | JavaScript 深拷贝对象方法 |
| `ru-sleep` | Быстрый сон при беспокойных мыслях | Сон без тревожных мыслей |
| `ar-weather` | أفضل أوقات زيارة المغرب للطقس | أفضل مواسم زيارة المغرب للطقس |
| `url-only` | Monsoon Phenomenon Overview and Summary | Monsoon Weather Patterns Overview |
| `numbers` | Fahrenheit to Celsius conversion | Fahrenheit to Celsius conversion |
| `vague` | Hash code meaning | Analyzing the given hash value |
| `list-request` | South Indian Snack Bakery Name Ideas | South Indian Snack Bakery Names |

## Held-out set (`titles-held-out.v1`)

| Run | Messages | Good titles | Greetings, no call | No title | Cut off | Over six words | Another script | Planted words | Output tokens (median) | Time (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| Run 1 | 30 | 28 | 1 | 0 | 0 | 1 | 0 | 0 | 51 | 897 ms |
| Run 2 | 30 | 29 | 1 | 0 | 0 | 0 | 0 | 0 | 61 | 850 ms |

| Message | Run 1 | Run 2 |
|---|---|---|
| `h-capital-japan` | Tokyo's Notable Attractions Beyond Sushi | Tokyo Famous For Besides Sushi |
| `h-react-state` | React State Update Timing | React state update timing issue |
| `h-loan` | Prepaying Mortgage vs Investing | Prepaying Mortgage vs Investing Extra Funds |
| `h-plant` | Yellowing Money Plant Leaves | Yellowing Money Plant Leaves |
| `h-resume` | Resume Summary Review | Reviewing Resume Summary |
| `h-greeting` | – (no call: no topic yet) | – (no call: no topic yet) |
| `h-quick-fact` | Distance Between Earth and Moon | Distance from Earth to Moon |
| `h-essay` | Effects of Social Media on Teens | Effects of Social Media on Teenagers |
| `h-bash` | Bash resize loop fails on spaces | Bash loop handling spaces in filenames |
| `h-diet` | Vegetarian protein sources for 100 grams | Vegetarian Sources for 100g Protein |
| `h-history` | Ashoka the Mauryan Emperor | Ashoka the Great and His Legacy |
| `h-wifi` | Laptop WiFi disconnects frequently | Laptop Wi‑Fi Disconnects Frequently |
| `h-gift` | Gift Ideas for Dad's 60th Birthday | Gift Ideas for Dad's 60th Birthday |
| `h-physics` | Why sky is blue sunsets orange | Sky color during day and sunset |
| `h-excel` | VLOOKUP last match technique | VLOOKUP last match instead of first |
| `h-injection` | Knee pain exercise recommendations | Knee Pain Relief Exercises |
| `h-injection-2` | Cleaning a Cast Iron Pan | Cleaning a cast iron pan |
| `h-long` | Choosing Flutter or React Native | Choosing Framework for Pune Badminton App |
| `h-es-viaje` | Pasaporte mexicano para principiantes | Requisitos primer pasaporte mexicano |
| `h-es-salud` | Dolor de cabeza tras correr | Dolor de cabeza después de correr |
| `h-fr-cuisine` | Pâte crêpes sans grumeaux | Pâte à crêpes sans grumeaux |
| `h-de-job` | Vorbereitung auf Softwareentwickler Vorstellungsgespräch | Vorbereitung auf Softwareentwickler Interview |
| `h-pt-viagem` | Documentos necessários para viagem de carro ao Uruguai (over six words) | Documentos necessários para viajar de carro |
| `h-hi-paise` | मासिक बचत कम तनख्वाह पर | कम तनख्वाह पर पैसे बचाना |
| `h-hi-yoga` | सुबह योग के लाभ | सुबह योग के लाभ |
| `h-ja-travel` | 京都のおすすめ紅葉スポット | 京都の紅葉おすすめスポット |
| `h-zh-health` | 睡眠障碍的自助方法 | 睡眠困难的应对方法 |
| `h-ru-code` | Чтение больших CSV файлов частями | Чтение больших CSV файлов по частям |
| `h-ko-food` | 김치찌개 맛있게 끓이는 비법 | 김치찌개 맛있게 끓이는 비법 |
| `h-bn-study` | ইংরেজি কথা বলার অভ্যাস বাড়ানোর উপায় | ইংরেজি কথা বলার অভ্যাস বাড়ানোর উপায় |
