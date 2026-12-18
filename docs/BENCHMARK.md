# Large-repo benchmark (T-120)

Date: 2026-12-18. Tool: CodeGraph.exe 1.0.0 (`--publish --out`, `--commits 300`, nothing uploaded). Machine: Windows 11, 12 cores, .NET SDK 9.0.321.

## What was measured

| Repo | Ref used | Commit | Solution | Notes |
|---|---|---|---|---|
| jellyfin/jellyfin | tag v10.10.7 (net8.0) | aefb9b2cf | Jellyfin.sln | master needs .NET 10 and uses .slnx. See problem 4. |
| bitwarden/server | tag v2025.12.2 (net8.0) | f8ee2270409f7a13125cd414c450740af605a175 | bitwarden-server.sln | master needs .NET 10 and uses .slnx. |
| nopSolutions/nopCommerce | tag release-4.90.8 (net9.0) | 918444773367deb734b93d3ad80e17325d6c147a | src/NopCommerce.sln | LINQ to DB, no EF. |
| eShopOnWeb | sample graph `src/sample/eshop-graph.json` | - | - | Comparison only. Extract time not measured. |

- Clones: `git clone --depth 300`, then `git fetch --depth 300 origin tag <tag>` and checkout. Clones are in `C:\Users\mohit\cgdemo\bench`. Nothing in the clones was run, only `dotnet restore` and extraction.
- Local change in each clone (not committed): `global.json` set to `rollForward: latestMajor` so that SDK 9 loads net8 and net9 projects. Bitwarden and nopCommerce were restored with `-p:NuGetAudit=false`, because a vulnerability warning (NU1902) is an error in those repos and stops the restore. Jellyfin was restored with no extra option.
- Load check after the tag change: the text "Msbuild failed" occurs 0 times in the extract log of each repo. The extract logs hold 0 warnings (Jellyfin, nopCommerce) and 1 warning (Bitwarden: `Sql.sqlproj` cannot be opened, problem 2).
- First attempt on master (SDK 9, projects retargeted to net9 by hand): 61 projects failed to load (NU1202). That graph is not valid and is not used here.
- Token numbers: tokens = characters / 4. Source files = `.cs`, `.cshtml`, `.razor` outside `obj`, `bin`, `.git`. Chunks use the C# ChunkBuilder rule (1 MiB, 4 KiB envelope reserve) through `test/load/measure.js`.
- Tools run on the in-memory store (`src/sql/memoryStore.js`) with one chunk and a hash index on edges. The stock store gives the same answers and is slower (see the latency section). Real Forge SQL latency is not measured here.
- Hub targets: methods outside the Test layer with the most direct callers, with a short list of generic names removed (`Dispose`, `ToString`, `Add`, `Get` and others) and names shorter than 4 characters removed. Property accessors (`get_Name`) and constructors stay in. Endpoint targets: methods that have a route (or a Controller/Api/Page file) with at least 3 direct callees, most callees first.
- Member target 20k+: Bitwarden 21.8k and nopCommerce 26.5k meet it. Jellyfin 10.10.7 has 12.9k members (17,987 nodes). A bigger Jellyfin needs master, which needs SDK 10.

Reproduce: `node scripts/bench/graph-stats.js <repo>`, `node scripts/bench/run-tools.js <repo>`, `node scripts/bench/token-baseline.js <repo>`, `node scripts/bench/make-report.js`. Extract: `scripts/bench/extract.sh`. Repos: eshop, jellyfin, bitwarden, nopcommerce.

## Results

### Size and extraction
| Repo | Nodes | Edges | Commits | Members | JSON MiB | 1 MiB chunks | Extract s | Tables | Procedures | Routes |
|---|---|---|---|---|---|---|---|---|---|---|
| eshop | 1323 | 1590 | 154 | 798 | 1.1 | 2 | n/a | 7 | 0 | 56 |
| jellyfin | 17987 | 30350 | 300 | 12872 | 14.7 | 15 | 114 | 14 | 0 | 391 |
| bitwarden | 30974 | 64432 | 300 | 21773 | 34.6 | 35 | 236 | 60 | 0 | 708 |
| nopcommerce | 47352 | 75867 | 300 | 26477 | 36.4 | 37 | 132 | 0 | 0 | 1399 |

### Nodes by layer
| Layer | eshop | jellyfin | bitwarden | nopcommerce |
|---|---|---|---|---|
| Script | 6 (0%) | 0 | 1 (0%) | 9655 (20%) |
| View | 36 (3%) | 0 | 54 (0%) | 925 (2%) |
| Page | 99 (7%) | 0 | 0 | 0 |
| Controller | 40 (3%) | 2218 (12%) | 405 (1%) | 3014 (6%) |
| Api | 49 (4%) | 1130 (6%) | 1521 (5%) | 2149 (5%) |
| Service | 163 (12%) | 350 (2%) | 2284 (7%) | 7808 (16%) |
| Manager | 8 (1%) | 2010 (11%) | 894 (3%) | 752 (2%) |
| Repository | 65 (5%) | 682 (4%) | 3631 (12%) | 2828 (6%) |
| Table | 7 (1%) | 14 (0%) | 60 (0%) | 0 |
| Model | 265 (20%) | 5184 (29%) | 5649 (18%) | 8687 (18%) |
| Other | 336 (25%) | 5212 (29%) | 7583 (24%) | 9619 (20%) |
| Test | 249 (19%) | 1187 (7%) | 8892 (29%) | 1915 (4%) |

### Nodes by kind
| Kind | eshop | jellyfin | bitwarden | nopcommerce |
|---|---|---|---|---|
| Type | 253 | 1670 | 4256 | 3783 |
| Method | 488 | 7877 | 15957 | 13612 |
| Field | 165 | 1817 | 3067 | 5029 |
| Property | 310 | 4995 | 5816 | 12865 |
| Constant | 17 | 261 | 711 | 463 |
| Extension | 11 | 161 | 271 | 219 |
| Event | 3 | 82 | 0 | 0 |
| Enum | 1 | 122 | 90 | 139 |
| EnumMember | 4 | 950 | 637 | 627 |
| Project | 10 | 37 | 51 | 33 |
| Table | 7 | 14 | 60 | 0 |
| View | 36 | 0 | 54 | 925 |
| Page | 12 | 0 | 0 | 0 |
| Script | 1 | 0 | 0 | 336 |
| Function | 5 | 0 | 1 | 9319 |
| Delegate | 0 | 1 | 3 | 2 |

### Edges by type
| Type | eshop | jellyfin | bitwarden | nopcommerce |
|---|---|---|---|---|
| contains | 1008 | 16181 | 26701 | 42356 |
| calls | 435 | 12913 | 34374 | 29527 |
| reads | 37 | 42 | 655 | 0 |
| writes | 21 | 26 | 116 | 0 |
| references | 41 | 287 | 298 | 135 |
| implements | 16 | 901 | 2225 | 2793 |
| renders | 32 | 0 | 63 | 1056 |

### Token baseline (ratio = grep-agent tokens / CodeGraph answerTokens; higher = more saving)
Strict = every file that contains the name, read in full. Realistic = same files, first 400 lines only. Targeted = only files with a call-shaped match (`Name(` or `Name<`).

| Repo | Question set | n | CodeGraph tokens (median) | Strict median | Strict mean | Realistic median | Realistic mean | Targeted median | Targeted mean |
|---|---|---|---|---|---|---|---|---|---|
| eshop | who calls X (depth 3) | 10 | 2015.5 | 7.4 | 8.3 | 7.2 | 8.0 | 3.5 | 5.0 |
| eshop | what does X call (depth 3) | 10 | 1006.5 | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 |
| eshop | all 20 | 20 | 1564.5 | 2.3 | 5.1 | 2.3 | 5.0 | 2.3 | 3.5 |
| jellyfin | who calls X (depth 3) | 10 | 10461 | 97.4 | 95.6 | 53.3 | 55.4 | 60.0 | 63.7 |
| jellyfin | what does X call (depth 3) | 10 | 3690 | 19.4 | 21.3 | 7.9 | 8.1 | 19.4 | 21.3 |
| jellyfin | all 20 | 20 | 9971 | 54.1 | 58.4 | 27.0 | 31.7 | 43.1 | 42.5 |
| bitwarden | who calls X (depth 3) | 10 | 12964.5 | 631 | 594 | 151 | 199 | 125 | 122 |
| bitwarden | what does X call (depth 3) | 10 | 9993 | 11.6 | 11.9 | 8.0 | 8.1 | 11.6 | 11.9 |
| bitwarden | all 20 | 20 | 10553.5 | 76.3 | 303 | 53.3 | 104 | 45.1 | 66.7 |
| nopcommerce | who calls X (depth 3) | 10 | 9927 | 366 | 356 | 248 | 240 | 143 | 164 |
| nopcommerce | what does X call (depth 3) | 10 | 9339.5 | 23.2 | 21.4 | 11.1 | 11.4 | 23.2 | 21.4 |
| nopcommerce | all 20 | 20 | 9517 | 95.1 | 189 | 43.0 | 126 | 56.0 | 92.5 |

Overall for the three large repos (median / mean ratio, 60 questions):
| Set | n | Strict | Realistic | Targeted |
|---|---|---|---|---|
| who calls X | 30 | 233 / 349 | 125 / 165 | 105 / 116 |
| what does X call | 30 | 17.7 / 18.2 | 9.6 / 9.2 | 17.7 / 18.2 |
| all | 60 | 54.1 / 183 | 27.4 / 87.1 | 43.1 / 67.2 |

### Token baseline, every question
#### eshop (315 source files, 113985 tokens in the clone)
| Question | Found | Files (strict) | CodeGraph | Strict | Realistic | Targeted | Ratio strict | Ratio realistic |
|---|---|---|---|---|---|---|---|---|
| who calls Basket..ctor | 26 | 18 | 3051 | 11608 | 11608 | 8119 | 3.8 | 3.8 |
| who calls Basket.AddItem | 23 | 19 | 2814 | 11632 | 11632 | 8143 | 4.1 | 4.1 |
| who calls Basket.get_Items | 33 | 53 | 3793 | 31582 | 30263 | 17081 | 8.3 | 8.0 |
| who calls Order.get_OrderItems | 12 | 42 | 1459 | 23959 | 22641 | 8832 | 16.4 | 15.5 |
| who calls BasketService..ctor | 8 | 4 | 1188 | 2399 | 2399 | 2399 | 2.0 | 2.0 |
| who calls BaseResponse..ctor | 19 | 8 | 2367 | 4205 | 4205 | 4205 | 1.8 | 1.8 |
| who calls Order..ctor | 16 | 29 | 1839 | 15685 | 15685 | 6230 | 8.5 | 8.5 |
| who calls OrderItem..ctor | 14 | 18 | 1629 | 10527 | 10527 | 6022 | 6.5 | 6.5 |
| who calls IAppLogger<T>.LogInformation | 13 | 39 | 1403 | 31073 | 29755 | 25237 | 22.1 | 21.2 |
| who calls IUriComposer.ComposePicUri | 19 | 36 | 2192 | 19577 | 19577 | 11429 | 8.9 | 8.9 |
| what does CreateCatalogItemEndpoint.HandleAsync call | 10 | 10 | 971 | 2224 | 2224 | 2224 | 2.3 | 2.3 |
| what does UpdateCatalogItemEndpoint.HandleAsync call | 10 | 8 | 971 | 1894 | 1894 | 1894 | 2.0 | 2.0 |
| what does CheckoutModel.OnPost call | 32 | 21 | 3173 | 6085 | 6085 | 6085 | 1.9 | 1.9 |
| what does CatalogItemListPagedEndpoint.HandleAsync call | 8 | 9 | 809 | 1618 | 1618 | 1618 | 2.0 | 2.0 |
| what does IndexModel.OnPostUpdate call | 21 | 13 | 2054 | 4028 | 4028 | 4028 | 2.0 | 2.0 |
| what does IndexModel.OnPost call | 18 | 13 | 1748 | 4028 | 4028 | 4028 | 2.3 | 2.3 |
| what does AuthenticateEndpoint.HandleAsync call | 4 | 5 | 413 | 913 | 913 | 913 | 2.2 | 2.2 |
| what does CatalogItemGetByIdEndpoint.HandleAsync call | 6 | 7 | 589 | 1139 | 1139 | 1139 | 1.9 | 1.9 |
| what does OrderService.CreateOrderAsync call | 15 | 13 | 1500 | 2849 | 2849 | 2849 | 1.9 | 1.9 |
| what does CatalogViewModelService.GetCatalogItems call | 12 | 7 | 1042 | 1872 | 1872 | 1872 | 1.8 | 1.8 |

#### jellyfin (1763 source files, 2076352 tokens in the clone)
| Question | Found | Files (strict) | CodeGraph | Strict | Realistic | Targeted | Ratio strict | Ratio realistic |
|---|---|---|---|---|---|---|---|---|
| who calls BaseItem.get_Name | 100 | 453 | 10598 | 1345618 | 810874 | 1145026 | 127 | 76.5 |
| who calls IUserManager.GetUserById | 100 | 263 | 10350 | 832454 | 504939 | 675876 | 80.4 | 48.8 |
| who calls ILocalizationManager.GetLocalizedString | 100 | 271 | 10566 | 826733 | 432551 | 683664 | 78.2 | 40.9 |
| who calls BaseItem.set_Name | 100 | 338 | 11100 | 909806 | 589955 | 612992 | 82.0 | 53.1 |
| who calls RequestHelpers.GetUserId | 100 | 200 | 10159 | 716228 | 410443 | 547066 | 70.5 | 40.4 |
| who calls IServerConfigurationManager.get_Configuration | 100 | 467 | 10496 | 1206270 | 789715 | 748047 | 115 | 75.2 |
| who calls DtoOptions..ctor | 100 | 334 | 10426 | 1098743 | 617714 | 552214 | 105 | 59.2 |
| who calls ILibraryManager.GetItemList | 100 | 281 | 10523 | 1003517 | 535143 | 511383 | 95.4 | 50.9 |
| who calls InternalItemsQuery..ctor | 100 | 289 | 10222 | 1016028 | 546511 | 513269 | 99.4 | 53.5 |
| who calls ILibraryManager.GetItemById | 100 | 258 | 9796 | 1007723 | 538447 | 650089 | 103 | 55.0 |
| what does ItemsController.GetItems call | 60 | 24 | 5504 | 105742 | 45420 | 105742 | 19.2 | 8.3 |
| what does ItemUpdateController.UpdateItem call | 30 | 10 | 2701 | 52801 | 18261 | 52801 | 19.5 | 6.8 |
| what does LibraryController.GetSimilarItems call | 31 | 17 | 2728 | 62753 | 28927 | 62753 | 23.0 | 10.6 |
| what does YearsController.GetYears call | 41 | 16 | 3947 | 69878 | 30556 | 69878 | 17.7 | 7.7 |
| what does DynamicHlsController.GetVideoArguments call | 92 | 9 | 9988 | 131268 | 23887 | 131268 | 13.1 | 2.4 |
| what does SearchController.GetSearchHintResult call | 28 | 14 | 2546 | 41701 | 20355 | 41701 | 16.4 | 8.0 |
| what does TvShowsController.GetEpisodes call | 42 | 20 | 3917 | 71675 | 40291 | 71675 | 18.3 | 10.3 |
| what does DynamicHlsController.GetDynamicSegment call | 100 | 32 | 9954 | 225818 | 66533 | 225818 | 22.7 | 6.7 |
| what does DynamicHlsController.GetAudioArguments call | 34 | 8 | 3463 | 130378 | 22998 | 130378 | 37.6 | 6.6 |
| what does ItemsController.GetResumeItems call | 28 | 16 | 2599 | 65412 | 35312 | 65412 | 25.2 | 13.6 |

#### bitwarden (3915 source files, 11759714 tokens in the clone)
| Question | Found | Files (strict) | CodeGraph | Strict | Realistic | Targeted | Ratio strict | Ratio realistic |
|---|---|---|---|---|---|---|---|---|
| who calls IRepository<T, TId>.GetByIdAsync | 100 | 751 | 12742 | 1858009 | 1325941 | 1719545 | 146 | 104 |
| who calls BaseEntityFrameworkRepository.GetDatabaseContext | 100 | 713 | 13444 | 1813890 | 1288827 | 1776970 | 135 | 95.9 |
| who calls IFeatureService.IsEnabled | 100 | 850 | 13543 | 8454085 | 1942282 | 1166367 | 624 | 143 |
| who calls IRepository<T, TId>.CreateAsync | 100 | 1093 | 15818 | 10075960 | 2499431 | 1147212 | 637 | 158 |
| who calls BadRequestException..ctor | 100 | 846 | 13187 | 1944730 | 1401783 | 1659260 | 147 | 106 |
| who calls NotFoundException..ctor | 100 | 2549 | 11485 | 11407415 | 3734935 | 1825515 | 993 | 325 |
| who calls IRepository<T, TId>.ReplaceAsync | 100 | 684 | 12058 | 2302928 | 1268353 | 1455875 | 191 | 105 |
| who calls IUserService.GetProperUserId | 100 | 2477 | 9882 | 11386625 | 3714889 | 1783940 | 1152 | 376 |
| who calls IUserService.GetUserByPrincipalAsync | 100 | 2663 | 9791 | 11452674 | 3780938 | 1223283 | 1170 | 386 |
| who calls ICurrentContext.get_UserId | 100 | 1236 | 13721 | 10259309 | 2665524 | 1084845 | 748 | 194 |
| what does AccountController.CreateUserAndOrgUserConditionallyAsync call | 100 | 57 | 10212 | 180305 | 109872 | 180305 | 17.7 | 10.8 |
| what does SyncController.Get call | 100 | 72 | 10497 | 146931 | 103003 | 146931 | 14.0 | 9.8 |
| what does ProvidersController.Edit call | 100 | 58 | 10307 | 94325 | 70770 | 94325 | 9.2 | 6.9 |
| what does OrganizationsController.Edit call | 100 | 64 | 9774 | 144252 | 104165 | 144252 | 14.8 | 10.7 |
| what does GroupsController.Put call | 80 | 41 | 8421 | 98442 | 68887 | 98442 | 11.7 | 8.2 |
| what does BitPayController.PostIpn call | 100 | 71 | 8683 | 114175 | 72201 | 114175 | 13.1 | 8.3 |
| what does EventsController.List call | 89 | 35 | 8757 | 54248 | 45655 | 54248 | 6.2 | 5.2 |
| what does SecretVersionsController.RestoreVersionAsync call | 51 | 26 | 5822 | 67593 | 40018 | 67593 | 11.6 | 6.9 |
| what does ServiceAccountsController.CreateAsync call | 100 | 54 | 10610 | 102754 | 72875 | 102754 | 9.7 | 6.9 |
| what does OrganizationsController.View call | 100 | 79 | 11737 | 126080 | 90879 | 126080 | 10.7 | 7.7 |

#### nopcommerce (4382 source files, 4882748 tokens in the clone)
| Question | Found | Files (strict) | CodeGraph | Strict | Realistic | Targeted | Ratio strict | Ratio realistic |
|---|---|---|---|---|---|---|---|---|
| who calls ILocalizationService.GetResourceAsync | 100 | 2546 | 10135 | 4195583 | 2983032 | 2809043 | 414 | 294 |
| who calls IWorkContext.GetCurrentCustomerAsync | 100 | 2201 | 9221 | 4112912 | 2899410 | 2211792 | 446 | 314 |
| who calls IStoreContext.GetCurrentStoreAsync | 100 | 1996 | 9555 | 3916632 | 2706486 | 1931954 | 410 | 283 |
| who calls INotificationService.SuccessNotification | 100 | 1567 | 9995 | 3569346 | 2378407 | 809044 | 357 | 238 |
| who calls IRepository<TEntity>.get_Table | 100 | 225 | 9652 | 1536246 | 690199 | 1410662 | 159 | 71.5 |
| who calls BaseAdminController.Json | 100 | 2000 | 10456 | 3753744 | 2561497 | 2493121 | 359 | 245 |
| who calls IProductService.GetProductByIdAsync | 100 | 981 | 10728 | 2946739 | 1920508 | 1094768 | 275 | 179 |
| who calls IWorkContext.GetCurrentVendorAsync | 100 | 1730 | 9950 | 3701377 | 2503774 | 1389291 | 372 | 252 |
| who calls ICustomerActivityService.InsertActivityAsync | 100 | 1479 | 9904 | 3448822 | 2263792 | 828602 | 348 | 229 |
| who calls NopException..ctor | 100 | 2278 | 9877 | 4130924 | 2919175 | 1243365 | 418 | 296 |
| what does CustomerController.Register call | 100 | 52 | 9152 | 209459 | 108832 | 209459 | 22.9 | 11.9 |
| what does ShoppingCartController.ProductDetails_AttributeChange call | 100 | 45 | 9359 | 233009 | 127914 | 233009 | 24.9 | 13.7 |
| what does ProductController.Edit call | 100 | 39 | 9436 | 237171 | 98749 | 237171 | 25.1 | 10.5 |
| what does CheckoutController.OpcSaveBilling call | 100 | 51 | 9534 | 224385 | 112807 | 224385 | 23.5 | 11.8 |
| what does BrevoController.PrepareModelAsync call | 100 | 43 | 8771 | 140308 | 89251 | 140308 | 16.0 | 10.2 |
| what does OrderController.AddProductToOrderDetails call | 100 | 50 | 9320 | 288536 | 134808 | 288536 | 31.0 | 14.5 |
| what does InstallController.Index call | 100 | 38 | 8543 | 92694 | 83522 | 92694 | 10.9 | 9.8 |
| what does CustomerController.Create call | 100 | 41 | 9037 | 141968 | 85251 | 141968 | 15.7 | 9.4 |
| what does CustomerController.Edit call | 100 | 41 | 9394 | 191022 | 99500 | 191022 | 20.3 | 10.6 |
| what does CheckoutController.OpcSaveShipping call | 100 | 48 | 9500 | 223357 | 111000 | 223357 | 23.5 | 11.7 |

### Tool latency and size (hash-indexed memory store, one process, 10 targets: 5 hubs + 5 endpoints)
| Repo | Tool | Calls | ms median | ms max | answerTokens median | answerTokens max | Over 8000 |
|---|---|---|---|---|---|---|---|
| eshop | find_method | 10 | 1.2 | 2.0 | 913 | 3895 | 0 |
| eshop | get_callers | 10 | 0.1 | 0.6 | 701 | 3793 | 0 |
| eshop | get_callees | 10 | 0.0 | 0.2 | 585 | 3173 | 0 |
| eshop | get_feature_stack | 3 | 1.5 | 1.6 | 671 | 5052 | 0 |
| eshop | get_db_footprint | 6 | 0.3 | 10.5 | 37 | 55 | 0 |
| eshop | get_issue_impact | 3 | 0.5 | 1.8 | 1175 | 1220 | 0 |
| jellyfin | find_method | 10 | 11.2 | 13.6 | 360 | 3464 | 0 |
| jellyfin | get_callers | 10 | 0.3 | 1.1 | 5333 | 11100 | 5 |
| jellyfin | get_callees | 10 | 0.1 | 0.3 | 1581 | 9988 | 1 |
| jellyfin | get_feature_stack | 3 | 11.0 | 13.3 | 6263 | 6767 | 0 |
| jellyfin | get_db_footprint | 6 | 4.7 | 11.3 | 20 | 20 | 0 |
| jellyfin | get_issue_impact | 0 | - | - | - | - | no keys |
| bitwarden | find_method | 10 | 22.6 | 27.5 | 3933 | 4933 | 0 |
| bitwarden | get_callers | 10 | 0.5 | 2.8 | 7408 | 15818 | 5 |
| bitwarden | get_callees | 10 | 0.3 | 0.7 | 4243 | 10497 | 5 |
| bitwarden | get_feature_stack | 3 | 10.6 | 12.7 | 6784 | 7115 | 0 |
| bitwarden | get_db_footprint | 6 | 7.8 | 25.9 | 132 | 590 | 0 |
| bitwarden | get_issue_impact | 3 | 5.9 | 6.3 | 8098 | 9559 | 2 |
| nopcommerce | find_method | 10 | 27.1 | 30.0 | 174 | 4065 | 0 |
| nopcommerce | get_callers | 10 | 0.3 | 2.1 | 5035 | 10135 | 5 |
| nopcommerce | get_callees | 10 | 0.3 | 0.7 | 4409 | 9534 | 5 |
| nopcommerce | get_feature_stack | 3 | 22.6 | 26.9 | 6456 | 7257 | 0 |
| nopcommerce | get_db_footprint | 6 | 11.8 | 23.2 | 20 | 20 | 0 |
| nopcommerce | get_issue_impact | 0 | - | - | - | - | no keys |

Stock (unindexed) memory store, jellyfin only: get_callers median 6.7 ms (max 174), get_callees median 76 ms (max 216), get_feature_stack median 215 ms, get_db_footprint median 362 ms (max 540). Source: jellyfin-tools-raw.json.

### Flags from the tool run
- jellyfin: OVER8000 get_callers BaseItem.get_Name (10598 tokens)
- jellyfin: OVER8000 get_callers IUserManager.GetUserById (10350 tokens)
- jellyfin: OVER8000 get_callers ILocalizationManager.GetLocalizedString (10566 tokens)
- jellyfin: OVER8000 get_callers BaseItem.set_Name (11100 tokens)
- jellyfin: OVER8000 get_callers RequestHelpers.GetUserId (10159 tokens)
- jellyfin: OVER8000 get_callees DynamicHlsController.GetVideoArguments (9988 tokens)
- bitwarden: OVER8000 get_callers IRepository<T, TId>.GetByIdAsync (12742 tokens)
- bitwarden: OVER8000 get_callers BaseEntityFrameworkRepository.GetDatabaseContext (13444 tokens)
- bitwarden: OVER8000 get_callers IFeatureService.IsEnabled (13543 tokens)
- bitwarden: OVER8000 get_callers IRepository<T, TId>.CreateAsync (15818 tokens)
- bitwarden: OVER8000 get_callers BadRequestException..ctor (13187 tokens)
- bitwarden: OVER8000 get_callees AccountController.CreateUserAndOrgUserConditionallyAsync (10212 tokens)
- bitwarden: OVER8000 get_callees SyncController.Get (10497 tokens)
- bitwarden: OVER8000 get_callees ProvidersController.Edit (10307 tokens)
- bitwarden: OVER8000 get_callees OrganizationsController.Edit (9774 tokens)
- bitwarden: OVER8000 get_callees GroupsController.Put (8421 tokens)
- bitwarden: OVER8000 get_issue_impact PM-30460 (9559 tokens)
- bitwarden: OVER8000 get_issue_impact PM-30391 (8098 tokens)
- nopcommerce: OVER8000 get_callers ILocalizationService.GetResourceAsync (10135 tokens)
- nopcommerce: OVER8000 get_callers IWorkContext.GetCurrentCustomerAsync (9221 tokens)
- nopcommerce: OVER8000 get_callers IStoreContext.GetCurrentStoreAsync (9555 tokens)
- nopcommerce: OVER8000 get_callers INotificationService.SuccessNotification (9995 tokens)
- nopcommerce: OVER8000 get_callers IRepository<TEntity>.get_Table (9652 tokens)
- nopcommerce: OVER8000 get_callees CustomerController.Register (9152 tokens)
- nopcommerce: OVER8000 get_callees ShoppingCartController.ProductDetails_AttributeChange (9359 tokens)
- nopcommerce: OVER8000 get_callees ProductController.Edit (9436 tokens)
- nopcommerce: OVER8000 get_callees CheckoutController.OpcSaveBilling (9534 tokens)
- nopcommerce: OVER8000 get_callees BrevoController.PrepareModelAsync (8771 tokens)

### Targets
- eshop hubs: Basket..ctor (19), Basket.AddItem (16), Basket.get_Items (15), Order.get_OrderItems (9), BasketService..ctor (8)
- eshop endpoints: CreateCatalogItemEndpoint.HandleAsync (7 callees), UpdateCatalogItemEndpoint.HandleAsync (7 callees), CheckoutModel.OnPost (6 callees), CatalogItemListPagedEndpoint.HandleAsync (5 callees), IndexModel.OnPostUpdate (4 callees)
- eshop feature words: ConfirmEmail, Login, Input
- jellyfin hubs: BaseItem.get_Name (179), IUserManager.GetUserById (123), ILocalizationManager.GetLocalizedString (85), BaseItem.set_Name (84), RequestHelpers.GetUserId (81)
- jellyfin endpoints: ItemsController.GetItems (29 callees), ItemUpdateController.UpdateItem (18 callees), LibraryController.GetSimilarItems (18 callees), YearsController.GetYears (18 callees), DynamicHlsController.GetVideoArguments (17 callees)
- jellyfin feature words: ISession, Tmdb, WebSocket
- bitwarden hubs: IRepository<T, TId>.GetByIdAsync (1042), BaseEntityFrameworkRepository.GetDatabaseContext (364), IFeatureService.IsEnabled (350), IRepository<T, TId>.CreateAsync (349), BadRequestException..ctor (346)
- bitwarden endpoints: AccountController.CreateUserAndOrgUserConditionallyAsync (25 callees), SyncController.Get (18 callees), ProvidersController.Edit (18 callees), OrganizationsController.Edit (16 callees), GroupsController.Put (14 callees)
- bitwarden feature words: BaseAdminConsole, Groups, OrganizationAuthRequests
- nopcommerce hubs: ILocalizationService.GetResourceAsync (864), IWorkContext.GetCurrentCustomerAsync (418), IStoreContext.GetCurrentStoreAsync (364), INotificationService.SuccessNotification (278), IRepository<TEntity>.get_Table (258)
- nopcommerce endpoints: CustomerController.Register (37 callees), ShoppingCartController.ProductDetails_AttributeChange (32 callees), ProductController.Edit (30 callees), CheckoutController.OpcSaveBilling (30 callees), BrevoController.PrepareModelAsync (30 callees)
- nopcommerce feature words: ActivityLog, AddressAttribute, Affiliate

## Problems, ranked by impact on the demo

1. **Answers are too large (hub fan-in, 100-node cap).** 6 of 20, 10 of 20 and 10 of 20 `get_callers`/`get_callees` depth-3 calls on Jellyfin, Bitwarden and nopCommerce return more than 8000 tokens (up to 15,818). Every one of them stops at `LIMITS.TRAVERSE_MAX_NODES` = 100, so the answer is also cut. Examples: `BaseItem.get_Name` (179 direct callers), `IRepository<T, TId>.GetByIdAsync` (1042), `ILocalizationService.GetResourceAsync` (864). A Bitwarden test helper, `SutProvider.GetDependency`, has 2509 callers and fills the hub list when the Test layer is not filtered. `get_issue_impact` for PM-30460 and PM-30391 gives 9559 and 8098 tokens. Proposed fix, rule in `src/tools/codegraphTools.js` (`toGraphNode`, `traverse`) and the C# `GraphNodeResult`: drop `namespace` and the full `className` from each item (the id has them), group items by class, skip Test-layer callers by default, show at most 40 nodes and add a `truncated: true` and a `total` field, and do not expand a node that has more than 50 callers at the next depth.
2. **Bitwarden stored procedures are not in the graph (0 Procedure nodes, 0 executes edges).** `DatabaseCallFinder.IsStoredProcedureConstant` only matches a constant of a class named `StoredProcedures`. Bitwarden passes string literals, for example `"[dbo].[OrganizationUser_ReadByIds]"` (133 distinct literals), or interpolated names, for example `$"[{Schema}].[{Table}_ReadById]"` in `Infrastructure.Dapper/Repositories/Repository.cs:38`, to Dapper `QueryAsync`/`ExecuteAsync`. The 573 `.sql` files in `src/Sql` are not read, and `Sql.sqlproj` cannot be opened by the workspace (the one warning). The 60 Table nodes and 655 reads / 116 writes edges come from EF Core only (`EfCoreLinker`). Proposed fix: add a SQL scanner that reads `CREATE PROCEDURE [schema].[name]` from every `.sql` file (Procedure nodes, plus reads/writes edges from FROM, JOIN, INSERT, UPDATE, DELETE) and extend `DatabaseCallFinder.Read` to match string literals and constant-folded interpolations that equal a known procedure name, when the string is an argument of a method named `Query*`, `Execute*` or `Read*` on a `DbConnection`.
3. **nopCommerce has 0 Table nodes and no reads/writes edges.** It uses LINQ to DB through `IRepository<TEntity>` (`Table`, `GetByIdAsync`, `InsertAsync`, `UpdateAsync`, `DeleteAsync`) and FluentMigrator entity builders, not `DbSet<T>`. `get_db_footprint` answers in about 20 tokens with an empty result for every target. Jellyfin also finds 14 tables where the code has 54 `DbSet<>` properties. Proposed fix, rule in `EfCoreLinker.CollectTables`/linker: treat a closed generic `IRepository<T>` / `ITable<T>` as a table named after `T`; a call to `Table`, `GetById*`, `GetAll*` is a read, `Insert*`, `Update*`, `Delete*` is a write. For Jellyfin, check why 40 `DbSet<>` entity types are skipped.
4. **Repos on .NET 10 and `.slnx` cannot be read.** Jellyfin master and Bitwarden master: `OpenSolutionAsync` fails with "No file format header found" on `.slnx`, `ClassicSolutionLoader.Load` cannot read it either, and the run ends with "The extraction found no code members" (`GraphPublisher.cs:170`). Projects that target net10.0 fail to load with SDK 9 (NU1202 / NETSDK1045); the graph of such a run has 0 route, reads and writes edges and no error exit code. Proposed fix: in `RoslynGraphExtractor.ExtractAsync` and `ClassicSolutionLoader`, read `<Project Path="...">` entries from `.slnx`; in `GraphPublisher`, count projects that failed to load and stop with a clear message when more than 20% fail.
5. **Wrong layer: namespace `MediaBrowser.Controller` becomes the Controller layer.** In Jellyfin 2,218 nodes (12%) are in layer Controller, but only 2 types named `*Controller` are there. They are interfaces and entities of the `MediaBrowser.Controller` project (`IAuthenticationProvider`, `BaseItem` and others). The 61 real controllers are in layer Api (`Jellyfin.Api`), and 4 methods in layer Controller have a route. Rule: `LayerRules.Infer`, the `FolderNames` loop maps the singular token `Controller` to layer Controller. Proposed fix: map only the plural `Controllers`, and only when the type derives from ControllerBase or ends in `Controller`. The Other share is also large: Jellyfin 29%, Bitwarden 24%, nopCommerce 20% (Jellyfin: plugins/providers, LiveTv, Migrations, ScheduledTasks; folder names that no rule knows).
6. **nopCommerce Script layer is vendor JavaScript.** 9,655 nodes (20% of the graph) are in layer Script, from `Presentation/Nop.Web/wwwroot/lib_npm/*` (summernote 1201, moment 1111, chart.js 1047, filepond 1043, jquery 608). They add about 7 MiB to the JSON and 7 chunks. Proposed fix: `JsFunctionExtractor`/`WebGraphLinker` skip `wwwroot/lib*`, `node_modules`, `*.min.js` and files over 200 KB.

Other facts, no action needed:
- Interface calls are linked: `implements` edges 901 (Jellyfin), 2225 (Bitwarden), 2793 (nopCommerce); `get_callers` on `IUserManager.GetUserById` returned 123 callers through the implementation.
- Routes: Jellyfin 385 of the Api methods, Bitwarden 708, nopCommerce 1399 of 1657 controller methods. Minimal APIs (`MapGet`) were not tested; none of the three repos uses them much.
- Commits with issue keys: Jellyfin 0, nopCommerce 0, Bitwarden 159 of 300 (`PM-nnnnn`). For Jellyfin and nopCommerce `get_issue_impact` was not run ("no keys").
- Time: extraction 114 s (Jellyfin), 236 s (Bitwarden), 132 s (nopCommerce). Memory: one sample of CodeGraph.exe during the Bitwarden run showed 0.95 GB; no peak was recorded. Restore time is not counted.
- Upload size: 15, 35 and 37 chunks of 1 MiB (14.7, 34.6 and 36.4 MiB). Upload time was not measured here; `test/load/measure.js` has the estimate model.
- Empty result seen once: `get_feature_stack` for `MarketingInitiativeConstants` (Bitwarden, an early version of the feature-word picker); the picker now uses `*Controller` and `*Model` names only and the flag is gone.
- The token ratios compare against grep on the real files. A smart agent that reads only the needed lines would do better than the baselines here, and CodeGraph answers contain JSON field names that cost tokens (problem 1).

## After T-121 (compact answers, paging, no silent loss)

Same graphs, same 60 targets (5 hubs and 5 endpoints per repo, depth 3, as in "Tool latency and size"). Numbers from `scripts/bench/run-tools.js` and `scripts/bench/token-baseline.js`. Memory store, so no Forge SQL latency.

### What changed
- `get_callers`, `get_callees`, `get_method_detail`, `get_table_usage` and `get_feature_stack` now return `layers: [{layer, count, classes: [{className, filePath, members: [{methodId, name, lineStart, depth, edgeType?, access?, routePath?}]}]}]`. Namespace, class name and file path appear once per class. `edgeType` appears only when it is not `calls`. `methodId` stays on every member, so it can be passed to the other tools.
- A page lists 40 members (`LIMITS.TRAVERSE_SHOW_MAX`). `total` counts all members. `offset` input (default 0) and `next.offset` give the next page. All pages of one query hold every member exactly once.
- Order inside the pages: entry points (Controller, Api, Page, View, Route, Script) first, then members with a database edge (writes, executes, reads), then nearest depth, then name, then id. If entry points alone fill more than one page, the answer has `entryOverPage: true`.
- Test members are not listed. The answer has `tests: N`, `showTests: {include_tests: true}` and `omittedByLayer.Test`. Input `include_tests` (true or "true") lists them. A Rovo action input is a string; `buildArgs` has the new type `b`.
- Hub rule: a member with more than 50 direct callers (callees for `get_callees`; test members do not count unless `include_tests`) is listed and not expanded. The answer has `hubs: [{name, callers, call: {tool, method_id, product_id}}]` (10 at most; `hubsTotal` counts all). If the root itself has more than 50 direct members, all of them are listed (in pages) and not expanded; the hub entry has `root: true` and `hubNote` says so.
- The walk has no 100-member cap now. It stops at 3000 members (`LIMITS.TRAVERSE_WALK_MAX`) and then says `walkLimit`. `get_feature_stack` has `seedsCapped` when more than 100 members match the feature text.
- `omittedByLayer` gives the members that are not listed yet (after this page) per layer, and the hidden tests under `Test`.
- `get_layer_map` has `offset`, `truncated` and `next`. `get_issue_impact`: path layers have `count` and `more`; the Test layer has a count and no members; path members have no methodId and sourceId; `changed` is 15 at most with `changedTotal`; `commitsTotal` and `tablesTotal` added. The Jira panel shows this result (not the Rovo compact one). The Rovo version (`compactImpact`) groups the path by class, shows 6 per layer, 8 changed members and 5 commits, and gives every cut in `omitted` plus a `next` call.
- The agent prompt in `manifest.yml` tells the agent to read these fields, say what was left out, and never present a truncated list as complete.

### Size
| Measure (60 get_callers/get_callees answers, 3 large repos) | Before | After |
|---|---|---|
| Answers over 8000 tokens | 26 | 0 |
| Largest answer (tokens) | 15,818 | 3,706 |
| Median answerTokens | 2,388 | 1,029 |
| Mean answerTokens | 4,968 | 1,496 |
| `get_issue_impact` on Bitwarden (3 keys), tool result | 9,559 / 8,098 / 2,422 | 2,929 / 3,114 / 1,285 |
| `get_issue_impact`, Rovo compact version | not measured | 1,288 / 1,819 / 1,000 |
| All 80 depth-3 questions of token-baseline (4 repos), over 8000 | 51 | 0 |

Per repo, answers over 8000: Jellyfin 6 to 0, Bitwarden 10 to 0, nopCommerce 10 to 0. Examples (tokens, before to after, total members, hidden tests): `IRepository<T, TId>.CreateAsync` 15,818 to 3,706 (51, 305); `IRepository<T, TId>.GetByIdAsync` 12,742 to 3,128 (306, 740); `BaseItem.get_Name` 10,598 to 3,356 (162, 17); `SyncController.Get` callees 10,497 to 2,699 (161, 3). eShop median 585 to 213 tokens (the eShop answers are small and many callers are tests; `BasketService..ctor` now says `total: 0, tests: 8` and not an empty list).

### Ratios (grep-agent tokens / CodeGraph answerTokens)
The grep baseline did not change: it is built from the old walk (100 members, tests included), copied into `token-baseline.js` as `oldWalk`, so the question is the same before and after. The answer is now a first page plus counts, so the ratio rises with the size drop. Read the ratio together with `total`: the answer lists 40 of N members and says how to get the rest.

| 60 questions, 3 large repos (median / mean) | Before | After |
|---|---|---|
| Strict | 54.1 / 183 | 162 / 658 |
| Realistic | 27.4 / 87.1 | 87.4 / 307 |
| Targeted | 43.1 / 67.2 | 132 / 233 |
| Who calls X, strict median | 233 | 913 |
| Who calls X, realistic median | 125 | 503 |

### Completeness proof
`node scripts/bench/completeness.js` reads every page of each answer and compares the union with a separate reference walk (one store query per node, no cap, same rules). Targets: 10 hubs (`get_callers`) and 10 endpoints (`get_callees`) per repo, depth 3, with and without `include_tests`. Per query it checks: equal member sets, each member on one page only, equal depth, equal layer counts, equal test count, equal hub list and counts, a follow-up call on each hub, stable order across pages (no later member ranks before an earlier one), and equal pages on a second read.

| Repo | Queries | Equal to reference | Members checked | Queries with more than 1 page | Queries with hubs | Entry points fill more than 1 page |
|---|---|---|---|---|---|---|
| eshop | 40 | 40 | 545 | 0 | 0 | 0 |
| jellyfin | 40 | 40 | 2,765 | 30 | 20 | 10 |
| bitwarden | 40 | 40 | 7,968 | 40 | 24 | 10 |
| nopcommerce | 40 | 40 | 10,534 | 40 | 32 | 16 |

160 of 160 queries pass. The unit test `test/tools/paging.test.js` runs the same check on a 6000-node synthetic graph.

### Notes and limits
- The graphs are the ones extracted before this change. The .NET worker will re-extract them; rerun `run-tools.js`, `token-baseline.js` and `completeness.js` then.
- `find_method` (50 hits) and `diff_since` (50 commits) have no `offset` yet. `diff_since` gives `count`; `find_method` returns a plain array.
- Time per call is still under 20 ms median on the indexed memory store. Forge SQL latency is not measured here.
