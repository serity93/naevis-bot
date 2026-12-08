-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('FEMALE', 'MALE', 'NONBINARY');

-- CreateEnum
CREATE TYPE "ActKind" AS ENUM ('GROUP', 'SOLO');

-- CreateTable
CREATE TABLE "Country" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Country_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nativeName" TEXT,
    "parentCompanyId" TEXT,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Act" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "kind" "ActKind" NOT NULL DEFAULT 'GROUP',
    "name" TEXT NOT NULL,
    "nativeName" TEXT,
    "debutDate" DATE,
    "disbandDate" DATE,
    "parentActId" TEXT,

    CONSTRAINT "Act_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActCompany" (
    "id" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "startDate" DATE,
    "endDate" DATE,

    CONSTRAINT "ActCompany_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Idol" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "stageName" TEXT NOT NULL,
    "nativeStageName" TEXT,
    "familyName" TEXT,
    "givenName" TEXT NOT NULL,
    "nativeFamilyName" TEXT,
    "nativeGivenName" TEXT,
    "birthDate" DATE,
    "birthCity" TEXT,
    "birthCountryCode" TEXT,
    "gender" "Gender" NOT NULL,

    CONSTRAINT "Idol_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdolNationality" (
    "idolId" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,

    CONSTRAINT "IdolNationality_pkey" PRIMARY KEY ("idolId","countryCode")
);

-- CreateTable
CREATE TABLE "ActMembership" (
    "id" TEXT NOT NULL,
    "idolId" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "joinDate" DATE,
    "leaveDate" DATE,

    CONSTRAINT "ActMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Position" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "Position_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "MembershipPosition" (
    "id" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "positionCode" TEXT NOT NULL,
    "startDate" DATE,
    "endDate" DATE,

    CONSTRAINT "MembershipPosition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdolAlias" (
    "id" TEXT NOT NULL,
    "idolId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,

    CONSTRAINT "IdolAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActAlias" (
    "id" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,

    CONSTRAINT "ActAlias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_name_key" ON "Company"("name");

-- CreateIndex
CREATE INDEX "Company_parentCompanyId_idx" ON "Company"("parentCompanyId");

-- CreateIndex
CREATE UNIQUE INDEX "Act_slug_key" ON "Act"("slug");

-- CreateIndex
CREATE INDEX "Act_kind_idx" ON "Act"("kind");

-- CreateIndex
CREATE INDEX "Act_name_idx" ON "Act"("name");

-- CreateIndex
CREATE INDEX "Act_parentActId_idx" ON "Act"("parentActId");

-- CreateIndex
CREATE INDEX "ActCompany_actId_idx" ON "ActCompany"("actId");

-- CreateIndex
CREATE INDEX "ActCompany_companyId_idx" ON "ActCompany"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "Idol_slug_key" ON "Idol"("slug");

-- CreateIndex
CREATE INDEX "Idol_stageName_idx" ON "Idol"("stageName");

-- CreateIndex
CREATE INDEX "IdolNationality_countryCode_idx" ON "IdolNationality"("countryCode");

-- CreateIndex
CREATE INDEX "ActMembership_actId_idx" ON "ActMembership"("actId");

-- CreateIndex
CREATE UNIQUE INDEX "ActMembership_idolId_actId_joinDate_key" ON "ActMembership"("idolId", "actId", "joinDate");

-- CreateIndex
CREATE INDEX "MembershipPosition_membershipId_idx" ON "MembershipPosition"("membershipId");

-- CreateIndex
CREATE INDEX "MembershipPosition_positionCode_idx" ON "MembershipPosition"("positionCode");

-- CreateIndex
CREATE INDEX "IdolAlias_alias_idx" ON "IdolAlias"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "IdolAlias_idolId_alias_key" ON "IdolAlias"("idolId", "alias");

-- CreateIndex
CREATE INDEX "ActAlias_alias_idx" ON "ActAlias"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "ActAlias_actId_alias_key" ON "ActAlias"("actId", "alias");

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_parentCompanyId_fkey" FOREIGN KEY ("parentCompanyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Act" ADD CONSTRAINT "Act_parentActId_fkey" FOREIGN KEY ("parentActId") REFERENCES "Act"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActCompany" ADD CONSTRAINT "ActCompany_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActCompany" ADD CONSTRAINT "ActCompany_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Idol" ADD CONSTRAINT "Idol_birthCountryCode_fkey" FOREIGN KEY ("birthCountryCode") REFERENCES "Country"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolNationality" ADD CONSTRAINT "IdolNationality_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolNationality" ADD CONSTRAINT "IdolNationality_countryCode_fkey" FOREIGN KEY ("countryCode") REFERENCES "Country"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActMembership" ADD CONSTRAINT "ActMembership_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActMembership" ADD CONSTRAINT "ActMembership_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipPosition" ADD CONSTRAINT "MembershipPosition_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "ActMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipPosition" ADD CONSTRAINT "MembershipPosition_positionCode_fkey" FOREIGN KEY ("positionCode") REFERENCES "Position"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolAlias" ADD CONSTRAINT "IdolAlias_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActAlias" ADD CONSTRAINT "ActAlias_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Rules Prisma can't express in the schema. Prisma doesn't diff CHECK
-- constraints, so later migrations leave these alone.

-- AddCheckConstraint
ALTER TABLE "Company" ADD CONSTRAINT "Company_not_own_parent_check" CHECK ("parentCompanyId" <> "id");

-- AddCheckConstraint
ALTER TABLE "Act" ADD CONSTRAINT "Act_not_own_parent_check" CHECK ("parentActId" <> "id");

-- AddCheckConstraint
-- A solo career is never a sub-unit. (That it has exactly one member spans
-- rows, so the import code keeps that rule.)
ALTER TABLE "Act" ADD CONSTRAINT "Act_solo_has_no_parent_check" CHECK ("kind" <> 'SOLO' OR "parentActId" IS NULL);

-- AddCheckConstraint
ALTER TABLE "Act" ADD CONSTRAINT "Act_dates_check" CHECK ("disbandDate" >= "debutDate");

-- AddCheckConstraint
ALTER TABLE "Act" ADD CONSTRAINT "Act_slug_format_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- AddCheckConstraint
ALTER TABLE "Idol" ADD CONSTRAINT "Idol_slug_format_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- AddCheckConstraint
ALTER TABLE "ActCompany" ADD CONSTRAINT "ActCompany_dates_check" CHECK ("endDate" >= "startDate");

-- AddCheckConstraint
ALTER TABLE "ActMembership" ADD CONSTRAINT "ActMembership_dates_check" CHECK ("leaveDate" >= "joinDate");

-- AddCheckConstraint
ALTER TABLE "MembershipPosition" ADD CONSTRAINT "MembershipPosition_dates_check" CHECK ("endDate" >= "startDate");

-- SeedPositions
INSERT INTO "Position" ("code", "name", "sortOrder") VALUES
    ('LEADER', 'Leader', 10),
    ('MAIN_VOCAL', 'Main Vocal', 20),
    ('LEAD_VOCAL', 'Lead Vocal', 30),
    ('VOCAL', 'Vocal', 40),
    ('MAIN_RAPPER', 'Main Rapper', 50),
    ('LEAD_RAPPER', 'Lead Rapper', 60),
    ('RAPPER', 'Rapper', 70),
    ('MAIN_DANCER', 'Main Dancer', 80),
    ('LEAD_DANCER', 'Lead Dancer', 90),
    ('DANCER', 'Dancer', 100),
    ('VISUAL', 'Visual', 110),
    ('CENTER', 'Center', 120);

-- SeedCountries: ISO 3166-1 alpha-2, English names from CLDR.
INSERT INTO "Country" ("code", "name") VALUES
    ('AD', 'Andorra'),
    ('AE', 'United Arab Emirates'),
    ('AF', 'Afghanistan'),
    ('AG', 'Antigua & Barbuda'),
    ('AI', 'Anguilla'),
    ('AL', 'Albania'),
    ('AM', 'Armenia'),
    ('AO', 'Angola'),
    ('AQ', 'Antarctica'),
    ('AR', 'Argentina'),
    ('AS', 'American Samoa'),
    ('AT', 'Austria'),
    ('AU', 'Australia'),
    ('AW', 'Aruba'),
    ('AX', 'Åland Islands'),
    ('AZ', 'Azerbaijan'),
    ('BA', 'Bosnia & Herzegovina'),
    ('BB', 'Barbados'),
    ('BD', 'Bangladesh'),
    ('BE', 'Belgium'),
    ('BF', 'Burkina Faso'),
    ('BG', 'Bulgaria'),
    ('BH', 'Bahrain'),
    ('BI', 'Burundi'),
    ('BJ', 'Benin'),
    ('BL', 'St. Barthélemy'),
    ('BM', 'Bermuda'),
    ('BN', 'Brunei'),
    ('BO', 'Bolivia'),
    ('BQ', 'Caribbean Netherlands'),
    ('BR', 'Brazil'),
    ('BS', 'Bahamas'),
    ('BT', 'Bhutan'),
    ('BV', 'Bouvet Island'),
    ('BW', 'Botswana'),
    ('BY', 'Belarus'),
    ('BZ', 'Belize'),
    ('CA', 'Canada'),
    ('CC', 'Cocos (Keeling) Islands'),
    ('CD', 'Congo - Kinshasa'),
    ('CF', 'Central African Republic'),
    ('CG', 'Congo - Brazzaville'),
    ('CH', 'Switzerland'),
    ('CI', 'Côte d’Ivoire'),
    ('CK', 'Cook Islands'),
    ('CL', 'Chile'),
    ('CM', 'Cameroon'),
    ('CN', 'China'),
    ('CO', 'Colombia'),
    ('CR', 'Costa Rica'),
    ('CU', 'Cuba'),
    ('CV', 'Cape Verde'),
    ('CW', 'Curaçao'),
    ('CX', 'Christmas Island'),
    ('CY', 'Cyprus'),
    ('CZ', 'Czechia'),
    ('DE', 'Germany'),
    ('DJ', 'Djibouti'),
    ('DK', 'Denmark'),
    ('DM', 'Dominica'),
    ('DO', 'Dominican Republic'),
    ('DZ', 'Algeria'),
    ('EC', 'Ecuador'),
    ('EE', 'Estonia'),
    ('EG', 'Egypt'),
    ('EH', 'Western Sahara'),
    ('ER', 'Eritrea'),
    ('ES', 'Spain'),
    ('ET', 'Ethiopia'),
    ('FI', 'Finland'),
    ('FJ', 'Fiji'),
    ('FK', 'Falkland Islands'),
    ('FM', 'Micronesia'),
    ('FO', 'Faroe Islands'),
    ('FR', 'France'),
    ('GA', 'Gabon'),
    ('GB', 'United Kingdom'),
    ('GD', 'Grenada'),
    ('GE', 'Georgia'),
    ('GF', 'French Guiana'),
    ('GG', 'Guernsey'),
    ('GH', 'Ghana'),
    ('GI', 'Gibraltar'),
    ('GL', 'Greenland'),
    ('GM', 'Gambia'),
    ('GN', 'Guinea'),
    ('GP', 'Guadeloupe'),
    ('GQ', 'Equatorial Guinea'),
    ('GR', 'Greece'),
    ('GS', 'South Georgia & South Sandwich Islands'),
    ('GT', 'Guatemala'),
    ('GU', 'Guam'),
    ('GW', 'Guinea-Bissau'),
    ('GY', 'Guyana'),
    ('HK', 'Hong Kong'),
    ('HM', 'Heard & McDonald Islands'),
    ('HN', 'Honduras'),
    ('HR', 'Croatia'),
    ('HT', 'Haiti'),
    ('HU', 'Hungary'),
    ('ID', 'Indonesia'),
    ('IE', 'Ireland'),
    ('IL', 'Israel'),
    ('IM', 'Isle of Man'),
    ('IN', 'India'),
    ('IO', 'British Indian Ocean Territory'),
    ('IQ', 'Iraq'),
    ('IR', 'Iran'),
    ('IS', 'Iceland'),
    ('IT', 'Italy'),
    ('JE', 'Jersey'),
    ('JM', 'Jamaica'),
    ('JO', 'Jordan'),
    ('JP', 'Japan'),
    ('KE', 'Kenya'),
    ('KG', 'Kyrgyzstan'),
    ('KH', 'Cambodia'),
    ('KI', 'Kiribati'),
    ('KM', 'Comoros'),
    ('KN', 'St. Kitts & Nevis'),
    ('KP', 'North Korea'),
    ('KR', 'South Korea'),
    ('KW', 'Kuwait'),
    ('KY', 'Cayman Islands'),
    ('KZ', 'Kazakhstan'),
    ('LA', 'Laos'),
    ('LB', 'Lebanon'),
    ('LC', 'St. Lucia'),
    ('LI', 'Liechtenstein'),
    ('LK', 'Sri Lanka'),
    ('LR', 'Liberia'),
    ('LS', 'Lesotho'),
    ('LT', 'Lithuania'),
    ('LU', 'Luxembourg'),
    ('LV', 'Latvia'),
    ('LY', 'Libya'),
    ('MA', 'Morocco'),
    ('MC', 'Monaco'),
    ('MD', 'Moldova'),
    ('ME', 'Montenegro'),
    ('MF', 'St. Martin'),
    ('MG', 'Madagascar'),
    ('MH', 'Marshall Islands'),
    ('MK', 'North Macedonia'),
    ('ML', 'Mali'),
    ('MM', 'Myanmar (Burma)'),
    ('MN', 'Mongolia'),
    ('MO', 'Macao'),
    ('MP', 'Northern Mariana Islands'),
    ('MQ', 'Martinique'),
    ('MR', 'Mauritania'),
    ('MS', 'Montserrat'),
    ('MT', 'Malta'),
    ('MU', 'Mauritius'),
    ('MV', 'Maldives'),
    ('MW', 'Malawi'),
    ('MX', 'Mexico'),
    ('MY', 'Malaysia'),
    ('MZ', 'Mozambique'),
    ('NA', 'Namibia'),
    ('NC', 'New Caledonia'),
    ('NE', 'Niger'),
    ('NF', 'Norfolk Island'),
    ('NG', 'Nigeria'),
    ('NI', 'Nicaragua'),
    ('NL', 'Netherlands'),
    ('NO', 'Norway'),
    ('NP', 'Nepal'),
    ('NR', 'Nauru'),
    ('NU', 'Niue'),
    ('NZ', 'New Zealand'),
    ('OM', 'Oman'),
    ('PA', 'Panama'),
    ('PE', 'Peru'),
    ('PF', 'French Polynesia'),
    ('PG', 'Papua New Guinea'),
    ('PH', 'Philippines'),
    ('PK', 'Pakistan'),
    ('PL', 'Poland'),
    ('PM', 'St. Pierre & Miquelon'),
    ('PN', 'Pitcairn Islands'),
    ('PR', 'Puerto Rico'),
    ('PS', 'Palestinian Territories'),
    ('PT', 'Portugal'),
    ('PW', 'Palau'),
    ('PY', 'Paraguay'),
    ('QA', 'Qatar'),
    ('RE', 'Réunion'),
    ('RO', 'Romania'),
    ('RS', 'Serbia'),
    ('RU', 'Russia'),
    ('RW', 'Rwanda'),
    ('SA', 'Saudi Arabia'),
    ('SB', 'Solomon Islands'),
    ('SC', 'Seychelles'),
    ('SD', 'Sudan'),
    ('SE', 'Sweden'),
    ('SG', 'Singapore'),
    ('SH', 'St. Helena'),
    ('SI', 'Slovenia'),
    ('SJ', 'Svalbard & Jan Mayen'),
    ('SK', 'Slovakia'),
    ('SL', 'Sierra Leone'),
    ('SM', 'San Marino'),
    ('SN', 'Senegal'),
    ('SO', 'Somalia'),
    ('SR', 'Suriname'),
    ('SS', 'South Sudan'),
    ('ST', 'São Tomé & Príncipe'),
    ('SV', 'El Salvador'),
    ('SX', 'Sint Maarten'),
    ('SY', 'Syria'),
    ('SZ', 'Eswatini'),
    ('TC', 'Turks & Caicos Islands'),
    ('TD', 'Chad'),
    ('TF', 'French Southern Territories'),
    ('TG', 'Togo'),
    ('TH', 'Thailand'),
    ('TJ', 'Tajikistan'),
    ('TK', 'Tokelau'),
    ('TL', 'Timor-Leste'),
    ('TM', 'Turkmenistan'),
    ('TN', 'Tunisia'),
    ('TO', 'Tonga'),
    ('TR', 'Türkiye'),
    ('TT', 'Trinidad & Tobago'),
    ('TV', 'Tuvalu'),
    ('TW', 'Taiwan'),
    ('TZ', 'Tanzania'),
    ('UA', 'Ukraine'),
    ('UG', 'Uganda'),
    ('UM', 'U.S. Outlying Islands'),
    ('US', 'United States'),
    ('UY', 'Uruguay'),
    ('UZ', 'Uzbekistan'),
    ('VA', 'Vatican City'),
    ('VC', 'St. Vincent & Grenadines'),
    ('VE', 'Venezuela'),
    ('VG', 'British Virgin Islands'),
    ('VI', 'U.S. Virgin Islands'),
    ('VN', 'Vietnam'),
    ('VU', 'Vanuatu'),
    ('WF', 'Wallis & Futuna'),
    ('WS', 'Samoa'),
    ('YE', 'Yemen'),
    ('YT', 'Mayotte'),
    ('ZA', 'South Africa'),
    ('ZM', 'Zambia'),
    ('ZW', 'Zimbabwe');
